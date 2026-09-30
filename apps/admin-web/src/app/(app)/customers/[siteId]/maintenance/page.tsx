import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createMaintenancePlanRow,
  getSite,
  listChecklistTemplates,
  listMaintenanceLabels,
  listSiteMaintenancePlan,
  updateMaintenancePlanRow,
} from '@argaman/api-client';
import type { ChecklistTemplate, MaintenancePlanRow, SiteSummary } from '@argaman/api-client';
import { MAINTENANCE_FREQUENCY_LABELS, hebrewCount } from '@argaman/shared-types';

import {
  Badge,
  BlockedNotice,
  CancelLink,
  Card,
  DateField,
  ErrorPanel,
  Field,
  FieldGrid,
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
  SelectField,
  SubmitButton,
  TextField,
} from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The preventive-maintenance plan of a site (round 2d part 2, decision 4ב):
 * the site card's "תוכנית תחזוקה מונעת" screen — a compact list of rows,
 * "+ הוספת שורה", editing a row, and removal that is deactivation — nothing
 * is deleted and the history stays readable. What each row asks for next,
 * and when it last happened, sit on the row.
 *
 * The owner and the office write (the matrix's `site_maintenance_plans`
 * rows); the technician meets what is due on the visit itself.
 */

const FREQUENCIES = [1, 2, 3, 6, 12] as const;

function baseHref(siteId: string): string {
  return `/customers/${siteId}/maintenance`;
}

async function addRow(formData: FormData) {
  'use server';

  const client = serverApiClient();
  const siteId = textField(formData, 'site_id');
  const choice = textField(formData, 'type_choice');
  const freeLabel = optionalTextField(formData, 'new_label');
  const back = `${baseHref(siteId)}?add=1`;

  const failure = await runAction(async () => {
    const template = choice.startsWith('t:') ? choice.slice(2) : null;
    const label = choice.startsWith('l:') ? choice.slice(2) : freeLabel;
    await createMaintenancePlanRow(client, siteId, {
      template_id: template,
      equipment_label: template === null ? label : null,
      quantity: Number(textField(formData, 'quantity')),
      frequency_months: Number(textField(formData, 'frequency_months')),
      anchor_date: optionalTextField(formData, 'anchor_date'),
    });
  });

  revalidatePath(baseHref(siteId));
  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(baseHref(siteId)));
}

async function saveRow(formData: FormData) {
  'use server';

  const client = serverApiClient();
  const siteId = textField(formData, 'site_id');
  const rowId = textField(formData, 'row_id');
  const intent = textField(formData, 'intent');
  const back = `${baseHref(siteId)}?row=${rowId}`;

  const failure = await runAction(async () => {
    if (intent === 'disable' || intent === 'enable') {
      await updateMaintenancePlanRow(client, siteId, rowId, { active: intent === 'enable' });
      return;
    }
    await updateMaintenancePlanRow(client, siteId, rowId, {
      equipment_label: optionalTextField(formData, 'equipment_label'),
      quantity: Number(textField(formData, 'quantity')),
      frequency_months: Number(textField(formData, 'frequency_months')),
      anchor_date: textField(formData, 'anchor_date'),
      expected_version: Number(textField(formData, 'expected_version')),
    });
  });

  revalidatePath(baseHref(siteId));
  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(baseHref(siteId)));
}

function frequencyLabel(months: number): string {
  return MAINTENANCE_FREQUENCY_LABELS[months] ?? `כל ${String(months)} חודשים`;
}

function rowStateBadge(row: MaintenancePlanRow) {
  if (!row.active) return <Badge label="הושבתה" tone="neutral" />;
  if (row.due_now === null) return null;
  if (row.due_now.overdue) return <Badge label="באיחור" tone="danger" />;
  return <Badge label="הגיע מועד" tone="warning" />;
}

export default async function SiteMaintenancePlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ add?: string; row?: string; error?: string; done?: string }>;
}) {
  const { siteId } = await params;
  const query = await searchParams;
  const actor = await currentActor();
  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return (
      <BlockedNotice
        title="תוכנית תחזוקה מונעת"
        detail="תוכנית התחזוקה נכתבת על ידי ההנהלה והמשרד."
      />
    );
  }

  let site: SiteSummary;
  let rows: MaintenancePlanRow[];
  let templates: ChecklistTemplate[] = [];
  let usedLabels: string[] = [];
  try {
    const client = serverApiClient();
    [site, rows, templates, usedLabels] = await Promise.all([
      getSite(client, siteId),
      listSiteMaintenancePlan(client, siteId),
      query.add === '1' ? listChecklistTemplates(client).catch(() => []) : Promise.resolve([]),
      query.add === '1' ? listMaintenanceLabels(client).catch(() => []) : Promise.resolve([]),
    ]);
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const adding = query.add === '1';
  const opened = rows.find((row) => row.id === query.row) ?? null;
  const active = rows.filter((row) => row.active);
  const disabled = rows.filter((row) => !row.active);

  const activeTemplates = templates.filter((template) => template.is_active);
  const known = new Set(activeTemplates.map((template) => template.name));
  const reusable = usedLabels.filter((label) => !known.has(label));

  return (
    <>
      <PageHeader
        title={`תוכנית תחזוקה מונעת · ${site.name}`}
        backHref={`/customers/${site.id}`}
        backLabel="חזרה לכרטיס הסניף"
        description="מה נבדק בכל ביקור, כל כמה זמן ובאיזו כמות — לפי מה שסוכם עם הלקוח. הטכנאי רואה בביקור רק שורות שהגיע מועדן."
        {...(!adding && opened === null
          ? { actions: <LinkButton href={`${baseHref(site.id)}?add=1`} label="+ הוספת שורה" /> }
          : {})}
      />

      <FormError code={query.error} />
      <FormSuccess message={query.done === '1' ? 'התוכנית עודכנה.' : undefined} />

      {adding && (
        <Section title="הוספת שורה">
          <FormCard
            title="שורה חדשה"
            description="הכמות היא מידע לטכנאי בלבד — אין לה השפעה על זמן, מחיר או חיוב. תאריך התחלה ריק מעגן את השורה לתחילת המסלול."
            action={addRow}
          >
            <HiddenField name="site_id" value={site.id} />
            <SelectField
              name="type_choice"
              label="סוג ציוד או ביקורת"
              required
              defaultValue=""
              options={[{ value: '', label: 'בחרו סוג' }]}
              groups={[
                ...(activeTemplates.length > 0
                  ? [
                      {
                        label: 'בדיקות תחזוקה',
                        options: activeTemplates.map((template) => ({
                          value: `t:${template.id}`,
                          label: template.name,
                        })),
                      },
                    ]
                  : []),
                ...(reusable.length > 0
                  ? [
                      {
                        label: 'שימשו בעבר',
                        options: reusable.map((label) => ({ value: `l:${label}`, label })),
                      },
                    ]
                  : []),
                { label: 'אחר', options: [{ value: 'other', label: 'אחר — הקלדה חופשית' }] },
              ]}
            />
            <TextField name="new_label" label="סוג הציוד (למי שבחר אחר)" />
            <div className="grid gap-3 sm:grid-cols-3">
              <NumberField name="quantity" label="כמות" kind="integer" defaultValue="1" required />
              <SelectField
                name="frequency_months"
                label="כל כמה זמן"
                required
                defaultValue="3"
                options={FREQUENCIES.map((months) => ({
                  value: String(months),
                  label: frequencyLabel(months),
                }))}
              />
              <DateField name="anchor_date" label="תאריך התחלה (ריק = תחילת המסלול)" />
            </div>
            <SubmitButton label="הוספת השורה" />
          </FormCard>
          <CancelLink href={baseHref(site.id)} />
        </Section>
      )}

      {opened !== null && (
        <Section title={`עריכת השורה · ${opened.equipment_label}`}>
          <Card>
            <FieldGrid>
              <Field label="המועד הבא" value={formatDate(opened.next_due)} />
              <Field
                label="בוצע לאחרונה"
                value={
                  opened.last_completed === null
                    ? 'עוד לא בוצע'
                    : `${formatDate(opened.last_completed.due_date)} · ${opened.last_completed.completed_by_name ?? ''}`
                }
              />
            </FieldGrid>
          </Card>
          <FormCard
            title="עדכון השורה"
            description="שינוי תדירות או תאריך התחלה משנה מועדים עתידיים בלבד: מה שכבר סומן אינו חוזר."
            action={saveRow}
          >
            <HiddenField name="site_id" value={site.id} />
            <HiddenField name="row_id" value={opened.id} />
            <HiddenField name="expected_version" value={String(opened.version)} />
            <HiddenField name="intent" value="save" />
            {opened.template_id === null ? (
              <TextField
                name="equipment_label"
                label="סוג הציוד"
                required
                defaultValue={opened.equipment_label}
              />
            ) : (
              <Field label="סוג הציוד" value={`${opened.equipment_label} (מתבנית הבדיקות)`} />
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <NumberField
                name="quantity"
                label="כמות"
                kind="integer"
                required
                defaultValue={String(opened.quantity)}
              />
              <SelectField
                name="frequency_months"
                label="כל כמה זמן"
                required
                defaultValue={String(opened.frequency_months)}
                options={FREQUENCIES.map((months) => ({
                  value: String(months),
                  label: frequencyLabel(months),
                }))}
              />
              <DateField
                name="anchor_date"
                label="תאריך התחלה"
                required
                defaultValue={opened.anchor_date}
              />
            </div>
            <SubmitButton label="שמירה" />
          </FormCard>
          <FormCard
            title={opened.active ? 'הסרת השורה' : 'הפעלה מחדש'}
            description={
              opened.active
                ? 'הסרה היא השבתה: דבר אינו נמחק, ההיסטוריה נשמרת, ואפשר להפעיל מחדש.'
                : 'השורה תחזור להופיע בביקורים כשמגיע מועדה.'
            }
            action={saveRow}
          >
            <HiddenField name="site_id" value={site.id} />
            <HiddenField name="row_id" value={opened.id} />
            <HiddenField name="intent" value={opened.active ? 'disable' : 'enable'} />
            <SubmitButton label={opened.active ? 'השבתת השורה' : 'הפעלת השורה מחדש'} />
          </FormCard>
          <CancelLink href={baseHref(site.id)} />
        </Section>
      )}

      {!adding && opened === null && (
        <>
          <Section
            title={`שורות התוכנית${active.length === 0 ? '' : ` · ${hebrewCount(active.length, 'שורה אחת', 'שורות')}`}`}
          >
            {active.length === 0 ? (
              <Note>
                התוכנית ריקה. "+ הוספת שורה" למעלה — או שהסניף פשוט עובד בלי תוכנית תחזוקה מונעת.
              </Note>
            ) : (
              <div className="space-y-2">
                {active.map((row) => (
                  <div
                    key={row.id}
                    className="flex min-h-[52px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-2"
                  >
                    <span className="min-w-0">
                      <span className="block font-heading text-sm font-bold text-ink">
                        {row.equipment_label} · {hebrewCount(row.quantity, 'פריט אחד', 'פריטים')} ·{' '}
                        {frequencyLabel(row.frequency_months)}
                      </span>
                      <span className="block text-xs text-placeholder">
                        המועד הבא: {formatDate(row.next_due)}
                        {row.last_completed === null
                          ? ' · עוד לא בוצע'
                          : ` · בוצע לאחרונה ${formatDate(row.last_completed.due_date)}`}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {rowStateBadge(row)}
                      <RowLink href={`${baseHref(site.id)}?row=${row.id}`} label="עריכה" />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Section>

          {disabled.length > 0 && (
            <Section title="שורות שהושבתו" description="דבר אינו נמחק; אפשר להפעיל מחדש.">
              <div className="space-y-2">
                {disabled.map((row) => (
                  <div
                    key={row.id}
                    className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-base px-3.5 py-2"
                  >
                    <span className="text-sm text-muted">
                      {row.equipment_label} · {hebrewCount(row.quantity, 'פריט אחד', 'פריטים')} ·{' '}
                      {frequencyLabel(row.frequency_months)}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <Badge label="הושבתה" tone="neutral" />
                      <RowLink href={`${baseHref(site.id)}?row=${row.id}`} label="פרטים" />
                    </span>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
    </>
  );
}
