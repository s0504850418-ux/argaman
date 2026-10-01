import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createChecklistTemplate,
  listChecklistTemplates,
  updateChecklistTemplate,
} from '@argaman/api-client';
import type { ChecklistTemplate } from '@argaman/api-client';
import { hebrewCount } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  Card,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { parseChecklistDescriptions } from '@argaman/client-core';

import { currentActor, hasRole } from '@/lib/actor';
import { assembleChecklistUpdate } from '@/lib/checklist-items';
import { serverApiClient } from '@/lib/api';
import { booleanField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * Preventive maintenance checklists.
 *
 * Round 2c gives the screen the list-then-detail shape: each list is one
 * compact row — its name, how many items, whether it is active — and opens
 * as a step (`?edit=<id>`) where the office edits the name, adds, removes
 * and reorders the items inside the one form (a line per item, in the order
 * the technician will see), and retires or restores it. Everybody else opens
 * the same step read-only, to see what is checked.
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
  const parsed = parseChecklistDescriptions(textField(formData, 'items'));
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

/**
 * "שמירת הרשימה": the name, the whole item list — replaced, not merged, so
 * the textarea's order IS the checklist's order — and the active toggle.
 */
async function update(formData: FormData) {
  'use server';

  const id = textField(formData, 'template_id');

  // Finding 18 (2026-10-01): descriptions and order are edited, keys are
  // internal — kept for existing items, minted for new ones.
  const parsed = assembleChecklistUpdate(formData);
  if (parsed.error !== null) {
    redirect(withError(`/checklists?edit=${id}`, parsed.error));
  }

  const failure = await runAction(async () => {
    await updateChecklistTemplate(serverApiClient(), id, {
      name: textField(formData, 'name') === '' ? null : textField(formData, 'name'),
      items: parsed.items,
      is_active: booleanField(formData, 'is_active'),
    });
  });

  revalidatePath('/checklists');

  if (failure !== null) redirect(withError(`/checklists?edit=${id}`, failure));
  redirect(withDone('/checklists'));
}

export default async function ChecklistsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; new?: string; edit?: string }>;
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

  const opened =
    params.edit === undefined
      ? null
      : (templates.find((template) => template.id === params.edit) ?? null);

  const columns: readonly Column<ChecklistTemplate>[] = [
    {
      header: 'שם הרשימה',
      cell: (template) => (
        <RowLink href={`/checklists?edit=${template.id}`} label={template.name} />
      ),
    },
    {
      header: 'פריטים',
      cell: (template) => hebrewCount(template.items.length, 'פריט אחד', 'פריטים'),
      numeric: true,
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
  ];

  return (
    <>
      <PageHeader
        title="בדיקות תחזוקה"
        description="בדיקות התחזוקה המונעת שהטכנאים ממלאים בביקור. רשימה נפתחת לצפייה ולעריכה."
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
            title="הגדרת בדיקות תחזוקה"
            description="רשימה שהוצאה משימוש נשארת על הביקורים שכבר השתמשו בה, ואינה נבחרת יותר לביקורים חדשים."
            action={create}
          >
            <TextField name="name" label="שם הרשימה" required />
            <TextAreaField name="items" label="פריטי הבדיקה" required rows={6} />
            <p className="text-xs text-muted">
              פריט אחד בכל שורה — התיאור בלבד, למשל <span className="font-mono">ניקוי מסננים</span>.
              המערכת שומרת לכל פריט מזהה פנימי קבוע, כך שתוצאה שנרשמה בעבר אינה מאבדת את הפריט שלה
              גם כשהתיאור משתנה.
            </p>
            <SubmitButton label="יצירת רשימה" />
          </FormCard>
          <CancelLink href="/checklists" />
        </Section>
      )}

      {opened !== null && mayEdit && (
        <Section title={`עריכת הרשימה — ${opened.name}`}>
          <FormCard
            title="שם, פריטים ומצב"
            description="הפריטים נשמרים בסדר שבו הם כתובים כאן — מוסיפים, מוחקים ומסדרים מחדש בתוך התיבה. רשימה שהוצאה משימוש נשארת על הביקורים שכבר השתמשו בה."
            action={update}
          >
            <HiddenField name="template_id" value={opened.id} />
            <TextField name="name" label="שם הרשימה" defaultValue={opened.name} />
            <p className="text-xs text-muted">
              עריכת תיאור אינה נוגעת בתוצאות שכבר נרשמו — הפריט נשאר אותו פריט. המיקום קובע את הסדר
              שהטכנאי רואה.
            </p>
            {opened.items.map((item, index) => (
              <div key={item.key} className="space-y-2 rounded-md border border-line bg-base p-3">
                <HiddenField name="item_key" value={item.key} />
                <TextField
                  name={`item_label__${item.key}`}
                  label={`פריט ${String(index + 1)} — תיאור`}
                  required
                  defaultValue={item.label}
                />
                <div className="flex items-end gap-4">
                  <div className="w-24">
                    <NumberField
                      name={`item_pos__${item.key}`}
                      label="מיקום"
                      kind="integer"
                      min={1}
                      defaultValue={String(index + 1)}
                    />
                  </div>
                  <CheckboxField name={`item_remove__${item.key}`} value="1" label="הסרת הפריט" />
                </div>
              </div>
            ))}
            <TextAreaField
              name="new_items"
              label="פריטים חדשים — תיאור בכל שורה (לא חובה)"
              rows={3}
            />
            <CheckboxField
              name="is_active"
              value="1"
              label="פעילה — נבחרת לביקורים חדשים"
              defaultChecked={opened.is_active}
            />
            <SubmitButton label="שמירת הרשימה" />
          </FormCard>
          <CancelLink href="/checklists" />
        </Section>
      )}

      {opened !== null && !mayEdit && (
        <Section title={opened.name}>
          <Card>
            <ol className="list-decimal space-y-1 ps-5 text-sm">
              {opened.items.map((item) => (
                <li key={item.key}>{item.label}</li>
              ))}
            </ol>
          </Card>
          <CancelLink href="/checklists" />
        </Section>
      )}

      <DataTable
        columns={columns}
        rows={templates}
        rowKey={(template) => template.id}
        empty="לא הוגדרו בדיקות תחזוקה."
      />

      <div className="mt-4">
        <Note>
          את הבדיקות ממלא הטכנאי המשובץ לביקור, באפליקציה; המשרד רואה את מה שמולא במסך הביקור.
        </Note>
      </div>
    </>
  );
}
