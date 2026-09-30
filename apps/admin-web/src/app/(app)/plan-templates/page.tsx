import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createPlanTemplate,
  listPlanTemplates,
  listSites,
  updatePlanTemplate,
} from '@argaman/api-client';
import type { PlanTemplate, SiteSummary } from '@argaman/api-client';
import { SOS_HOURLY_RATE_OPTIONS, hebrewCount } from '@argaman/shared-types';

import { FilterPanel, NavRow, NavRows } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  CheckboxField,
  Card,
  DataTable,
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
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatAmount, formatMoney } from '@/lib/format';
import {
  booleanField,
  moneyField,
  optionalMoneyField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The plan catalog — the packages the business sells (DECISIONS.md §29).
 *
 * Round 2c gives it the entity shape: the main list is the packages on offer,
 * one compact row each — the name, the monthly price, and how many customers
 * are on it — plus "חוזים בהתאמה אישית" for the plans agreed outside the
 * price list. A row opens the package (`?template=<id>`): its facts, who is
 * on it, and "עריכת המסלול" as a step. Retired packages sit behind the one
 * filter ("הצגת מסלולים שהופסקו").
 *
 * A site's plan is filled in from one of these on the site's plan screen, so
 * nobody types visits, hours and a price by hand per site. Editing a package
 * here changes the next plan made from it and never one already agreed: a
 * site plan is a snapshot, and its history stays what the customer signed.
 *
 * The office reads the list; management edits it (routes/plan-templates.ts).
 * A package is retired rather than deleted, because the plans made from it
 * still name it.
 *
 * `linked_site_count` on a template, `plan_template_id` on `GET /sites` and
 * `plan_matches_template` on a site are optional server extensions: until
 * the server sends them the count is a dash and the linked-sites list says
 * it is not available yet, rather than guessing.
 */

const PATH = '/plan-templates';

/** The custom-contracts pseudo-package: the plans made from no template. */
const CUSTOM = 'custom';

function templateHref(id: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ template: id });
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return `${PATH}?${query.toString()}`;
}

async function create(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await createPlanTemplate(serverApiClient(), {
      name: textField(formData, 'name'),
      visits_per_month: Number(textField(formData, 'visits_per_month')),
      hours_per_visit: textField(formData, 'hours_per_visit'),
      monthly_price: moneyField(formData, 'monthly_price'),
      sos_hourly_rate: optionalMoneyField(formData, 'sos_hourly_rate'),
    });
  });

  revalidatePath(PATH);

  // A refusal reopens the form, so the reason is read beside it.
  if (failure !== null) redirect(withError(`${PATH}?new=1`, failure));
  redirect(withDone(PATH));
}

/**
 * The emergency fee arrives as the closed choice (round 2c): one of the price
 * list's rates, "ללא חיוב", or "סכום אחר" with the amount beside it.
 */
function sosRateFrom(formData: FormData): string | null {
  const choice = textField(formData, 'sos_choice');
  if (choice === '') return null;
  if (choice === 'other') return optionalMoneyField(formData, 'sos_other');
  return choice;
}

async function update(formData: FormData) {
  'use server';

  const templateId = textField(formData, 'template_id');

  const failure = await runAction(async () => {
    await updatePlanTemplate(serverApiClient(), templateId, {
      name: textField(formData, 'name'),
      visits_per_month: Number(textField(formData, 'visits_per_month')),
      hours_per_visit: textField(formData, 'hours_per_visit'),
      monthly_price: moneyField(formData, 'monthly_price'),
      sos_hourly_rate: sosRateFrom(formData),
      is_active: booleanField(formData, 'is_active'),
    });
  });

  revalidatePath(PATH);

  if (failure !== null) redirect(withError(templateHref(templateId, { edit: '1' }), failure));
  redirect(withDone(templateHref(templateId)));
}

/** "לקוח אחד", "5 לקוחות", or the dash of a server that cannot count yet. */
function linkedCount(template: PlanTemplate): string {
  return template.linked_site_count === undefined
    ? '—'
    : hebrewCount(template.linked_site_count, 'לקוח אחד', 'לקוחות');
}

/** The five fields of a new package (the edit step has its own copy). */
function TermsFields() {
  return (
    <>
      <TextField name="name" label="שם המסלול" required />
      <NumberField
        name="visits_per_month"
        label="ביקורים בחודש"
        kind="integer"
        required
        hint="2 = כל שבועיים, 4 = שבועי"
      />
      <NumberField
        name="hours_per_visit"
        label="שעות לביקור"
        kind="decimal"
        required
        hint="למשל 2.00"
      />
      <NumberField
        name="monthly_price"
        label="מחיר חודשי, לפני מע״מ"
        kind="decimal"
        required
        hint="למשל 2,400"
      />
      <NumberField
        name="sos_hourly_rate"
        label="דמי קריאת חירום"
        kind="decimal"
        hint={`התעריפים בשימוש: ${SOS_HOURLY_RATE_OPTIONS.map((rate) => formatAmount(rate)).join(' · ')}. ריק = קריאת חירום במסלול לא תחויב.`}
      />
    </>
  );
}

export default async function PlanTemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    done?: string;
    new?: string;
    template?: string;
    edit?: string;
    sites?: string;
    discontinued?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const showDiscontinued = params.discontinued === '1';
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin']);

  let templates: PlanTemplate[];
  try {
    templates = await listPlanTemplates(serverApiClient());
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  /*
   * The server has shown it knows the template↔site linkage only once it
   * sends `linked_site_count`; until then `GET /sites?plan_template_id=` on
   * an older server would ignore the filter and answer with every site,
   * which is worse than saying the list is not available.
   */
  const serverKnowsLinkage = templates.some((template) => template.linked_site_count !== undefined);

  const offered = templates.filter((template) => template.is_active);
  const discontinued = templates.filter((template) => !template.is_active);

  const opened =
    params.template !== undefined && params.template !== CUSTOM
      ? (templates.find((template) => template.id === params.template) ?? null)
      : null;
  const openedCustom = params.template === CUSTOM;
  const editing = mayEdit && opened !== null && params.edit === '1';
  const listingSites = (opened !== null || openedCustom) && params.sites === '1';

  // The linked sites, read only when asked for and only when safe to ask.
  let linkedSites: SiteSummary[] | null = null;
  if (listingSites && serverKnowsLinkage) {
    try {
      linkedSites = (
        await listSites(serverApiClient(), {
          plan_template_id: openedCustom ? CUSTOM : (opened?.id ?? undefined),
          limit: 200,
        })
      ).items;
    } catch {
      linkedSites = null;
    }
  }

  const siteColumns: readonly Column<SiteSummary>[] = [
    {
      header: 'סניף',
      cell: (site) => <RowLink href={`/customers/${site.id}`} label={site.name} />,
    },
    { header: 'לקוח', cell: (site) => site.customer_name },
    {
      header: 'תנאים',
      cell: (site) =>
        site.plan_matches_template === false ? (
          <Badge label="תנאים שונים מהמסלול" tone="warning" />
        ) : (
          '—'
        ),
    },
  ];

  // ---------------------------------------------------------------- detail
  if (opened !== null || openedCustom) {
    const backLabel = 'חזרה למחירון המסלולים';
    return (
      <>
        <PageHeader
          title={openedCustom ? 'חוזים בהתאמה אישית' : (opened?.name ?? '')}
          description={
            openedCustom
              ? 'הסניפים שהמסלול שלהם סוכם במיוחד, מחוץ למחירון. כל סניף נפתח לכרטיס שלו.'
              : 'שינוי כאן חל על המסלולים שייבחרו מעכשיו — מסלול שכבר נקבע לסניף נשאר כפי שסוכם.'
          }
          backHref={PATH}
          backLabel={backLabel}
        />

        <FormError code={params.error} />
        <FormSuccess message={params.done === '1' ? 'המחירון נשמר.' : undefined} />

        {opened !== null && (
          <Card>
            <FieldGrid>
              <Field label="ביקורים בחודש" value={String(opened.visits_per_month)} />
              <Field label="שעות לביקור" value={opened.hours_per_visit} />
              <Field label="מחיר חודשי לפני מע״מ" value={formatMoney(opened.monthly_price)} />
              <Field
                label="דמי קריאת חירום"
                value={
                  opened.sos_hourly_rate === null
                    ? 'לא הוגדר — קריאת חירום לא תחויב'
                    : formatMoney(opened.sos_hourly_rate)
                }
              />
              <Field
                label="מצב"
                value={
                  opened.is_active ? (
                    <Badge label="פעיל" tone="positive" />
                  ) : (
                    <Badge label="הופסק" tone="neutral" />
                  )
                }
              />
            </FieldGrid>
          </Card>
        )}

        {editing && opened !== null ? (
          <Section title="עריכת המסלול">
            <FormCard
              title={`עריכת ${opened.name}`}
              description="השינוי חל על סניפים חדשים בלבד; סניפים קיימים נשארים כפי שסוכם איתם."
              action={update}
            >
              <HiddenField name="template_id" value={opened.id} />
              <TextField name="name" label="שם המסלול" required defaultValue={opened.name} />
              <NumberField
                name="visits_per_month"
                label="ביקורים בחודש"
                kind="integer"
                required
                defaultValue={String(opened.visits_per_month)}
                hint="2 = כל שבועיים, 4 = שבועי"
              />
              <NumberField
                name="hours_per_visit"
                label="שעות לביקור"
                kind="decimal"
                required
                defaultValue={opened.hours_per_visit}
                hint="למשל 2.00"
              />
              <NumberField
                name="monthly_price"
                label="מחיר חודשי, לפני מע״מ"
                kind="decimal"
                required
                defaultValue={formatAmount(opened.monthly_price)}
                hint="למשל 2,400"
              />
              {/* The fee is one of the price list's rates (a closed choice,
                  principle 2); "סכום אחר" opens the amount box in CSS alone,
                  as the service-area field does. */}
              <div className="group space-y-3">
                <SelectField
                  name="sos_choice"
                  label="דמי קריאת חירום"
                  defaultValue={
                    opened.sos_hourly_rate === null
                      ? ''
                      : (SOS_HOURLY_RATE_OPTIONS as readonly string[]).includes(
                            opened.sos_hourly_rate,
                          )
                        ? opened.sos_hourly_rate
                        : 'other'
                  }
                  options={[
                    { value: '', label: 'ללא חיוב על קריאת חירום' },
                    ...SOS_HOURLY_RATE_OPTIONS.map((rate) => ({
                      value: rate,
                      label: formatMoney(rate),
                    })),
                    { value: 'other', label: 'סכום אחר' },
                  ]}
                />
                <div className="hidden group-has-[option[value=other]:checked]:block">
                  <NumberField
                    name="sos_other"
                    label="הסכום האחר"
                    kind="decimal"
                    defaultValue={formatAmount(opened.sos_hourly_rate)}
                    hint="לפני מע״מ. רק כשנבחר ״סכום אחר״."
                  />
                </div>
              </div>
              <CheckboxField
                name="is_active"
                value="1"
                label="פעיל — מוצע לסניפים"
                defaultChecked={opened.is_active}
              />
              <SubmitButton label="שמירת המסלול" />
            </FormCard>
            <CancelLink href={templateHref(opened.id)} />
          </Section>
        ) : (
          <Section>
            <NavRows>
              {serverKnowsLinkage && !listingSites && (
                <NavRow
                  href={
                    openedCustom
                      ? templateHref(CUSTOM, { sites: '1' })
                      : templateHref(opened?.id ?? '', { sites: '1' })
                  }
                  title={
                    openedCustom
                      ? 'הסניפים בחוזים בהתאמה אישית'
                      : `לקוחות במסלול זה · ${opened === null ? '—' : linkedCount(opened)}`
                  }
                  explanation="כל סניף נפתח לכרטיס שלו."
                />
              )}
              {mayEdit && opened !== null && (
                <NavRow
                  href={templateHref(opened.id, { edit: '1' })}
                  title="עריכת המסלול"
                  explanation="ביקורים, שעות, מחיר ודמי חירום. חל על סניפים חדשים בלבד."
                />
              )}
            </NavRows>
          </Section>
        )}

        {listingSites && (
          <Section title={openedCustom ? 'הסניפים בחוזים בהתאמה אישית' : 'לקוחות במסלול זה'}>
            {linkedSites === null ? (
              <Note>
                המערכת עדיין אינה יודעת למנות אילו סניפים נמצאים על מסלול — הרשימה תופיע כאן כשצד
                השרת יתמוך בכך. בינתיים הסניפים נפתחים דרך רשימת הלקוחות.
              </Note>
            ) : (
              <DataTable
                columns={siteColumns}
                rows={linkedSites}
                rowKey={(site) => site.id}
                empty="אין סניפים על המסלול הזה."
              />
            )}
          </Section>
        )}

        {(opened !== null || openedCustom) && !serverKnowsLinkage && !editing && (
          <Note>
            מניין הלקוחות שעל כל מסלול, ורשימת הסניפים שלו, יופיעו כאן כשצד השרת ילמד למנות אותם.
            בינתיים הסניפים נפתחים דרך רשימת הלקוחות.
          </Note>
        )}
      </>
    );
  }

  // ------------------------------------------------------------------ list
  return (
    <>
      <PageHeader
        title="מחירון מסלולים"
        description="המסלולים שהעסק מוכר. כל המחירים לפני מע״מ. מסלול נפתח לפרטים ולעריכה."
        {...(mayEdit && !adding
          ? { actions: <LinkButton href={`${PATH}?new=1`} label="מסלול חדש" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'המחירון נשמר.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayEdit && adding && (
        <Section title="מסלול חדש">
          <FormCard title="הוספת מסלול למחירון" action={create}>
            <TermsFields />
            <SubmitButton label="הוספה" />
          </FormCard>
          <CancelLink href={PATH} />
        </Section>
      )}

      <NavRows>
        {offered.map((template) => (
          <NavRow
            key={template.id}
            href={templateHref(template.id)}
            title={template.name}
            explanation={`${formatMoney(template.monthly_price)} לחודש · ${linkedCount(template)}`}
          />
        ))}
        <NavRow
          href={templateHref(CUSTOM)}
          title="חוזים בהתאמה אישית"
          explanation="סניפים שהמסלול שלהם סוכם במיוחד, מחוץ למחירון."
        />
      </NavRows>

      <div className="mt-4">
        <FilterPanel
          action={PATH}
          activeCount={showDiscontinued ? 1 : 0}
          clearHref={PATH}
          open={showDiscontinued}
        >
          <CheckboxField
            name="discontinued"
            value="1"
            label="הצגת מסלולים שהופסקו"
            defaultChecked={showDiscontinued}
          />
        </FilterPanel>
      </div>

      {showDiscontinued && (
        <Section
          title="מסלולים שהופסקו"
          description="מסלול שהופסק אינו מוצע יותר לסניפים, ונשאר על הסניפים שכבר נבחר להם."
        >
          <NavRows>
            {discontinued.map((template) => (
              <NavRow
                key={template.id}
                href={templateHref(template.id)}
                title={template.name}
                explanation={`${formatMoney(template.monthly_price)} לחודש · ${linkedCount(template)} · הופסק`}
              />
            ))}
          </NavRows>
          {discontinued.length === 0 && <Note>אין מסלולים שהופסקו.</Note>}
        </Section>
      )}

      <div className="mt-4">
        <Note>
          מסלול של סניף נבחר מהמחירון במסך המסלול של הסניף. שינוי כאן חל על המסלולים שייבחרו מעכשיו
          — מסלול שכבר נקבע לסניף, והחיובים שיצאו ממנו, נשארים כפי שסוכמו.
          {mayEdit ? '' : ' עריכת המחירון שמורה להנהלה.'}
        </Note>
      </div>
    </>
  );
}
