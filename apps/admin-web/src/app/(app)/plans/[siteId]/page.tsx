import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  changeSitePlan,
  freezeSitePlan,
  generateVisits,
  getSite,
  getSitePlan,
  listPlanTemplates,
} from '@argaman/api-client';
import type { PlanTemplate, SitePlan } from '@argaman/api-client';
import {
  DEFAULT_VISIT_START,
  VISIT_DAYS,
  upcomingVersionLine,
  versionEndLabel,
  versionStatusLabel,
  visitPatternFor,
} from '@argaman/client-core';
import { SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';

import { NavRow, NavRows } from '@/components/entity-ui';
import {
  CancelLink,
  Card,
  DataTable,
  DateField,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  Note,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  TimeField,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { QuotaSection } from '@/components/quota-section';
import { serverApiClient } from '@/lib/api';
import { formatAmount, formatDate, formatMoney, orDash } from '@/lib/format';
import {
  moneyField,
  optionalMoneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The plan of one site, and the two ways it may move.
 *
 * Neither form decides anything. A change is upgrade-only and takes thirty
 * days' notice; a freeze has its own price rule and its own minimum. All of
 * that lives in the business rules and is enforced by the API, which also
 * rewrites the visits already generated for the version being replaced and
 * reports how many it withdrew and created. The screen's job is to collect the
 * figures and show the answer, including the refusal when there is one.
 *
 * Round 2c: the three forms — from the price list, by hand, and the freeze —
 * are steps (`?change=template|manual|freeze`) behind navigation rows, one
 * open at a time, rather than three cards side by side. "יצירת ביקורים"
 * (`?generate=1`) fills this site's rolling half-year from its pattern, the
 * same `POST /scheduling/generate` the schedule screen runs.
 *
 * Money is a decimal string from the form to the API. Nothing here multiplies,
 * halves or rounds a price: the freeze's default of half the current price is
 * computed by the server, which is why the field may simply be left empty.
 */

function planHref(siteId: string): string {
  return `/plans/${siteId}`;
}

/**
 * The weekly pattern, when the form asked for one: only for a site that has
 * none yet (round 2a, 2026-09-29). Without a pattern a plan rolls forward no
 * visits at all, which is what a first plan set here used to do.
 */
function patternFrom(
  formData: FormData,
  terms: { visitsPerMonth: number; hoursPerVisit: string; validFrom: string },
): { pattern: ReturnType<typeof visitPatternFor> } | Record<string, never> {
  const day = textField(formData, 'visit_day');
  if (day === '') return {};
  return {
    pattern: visitPatternFor({
      ...terms,
      dayOfWeek: Number(day),
      startTime: textField(formData, 'visit_time') || DEFAULT_VISIT_START,
    }),
  };
}

async function change(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  let withdrawn = 0;
  let created = 0;

  const failure = await runAction(async () => {
    const result = await changeSitePlan(serverApiClient(), siteId, {
      plan_type: textField(formData, 'plan_type') === 'frozen' ? 'frozen' : 'standard',
      visits_per_month: Number(textField(formData, 'visits_per_month')),
      hours_per_visit: textField(formData, 'hours_per_visit'),
      monthly_price: moneyField(formData, 'monthly_price'),
      sos_hourly_rate: optionalMoneyField(formData, 'sos_hourly_rate'),
      min_visits_guaranteed:
        textField(formData, 'min_visits_guaranteed') === ''
          ? null
          : Number(textField(formData, 'min_visits_guaranteed')),
      discount_notes: optionalTextField(formData, 'discount_notes'),
      valid_from: textField(formData, 'valid_from'),
      change_reason: optionalTextField(formData, 'change_reason'),
      ...patternFrom(formData, {
        visitsPerMonth: Number(textField(formData, 'visits_per_month')),
        hoursPerVisit: textField(formData, 'hours_per_visit'),
        validFrom: textField(formData, 'valid_from'),
      }),
    });
    withdrawn = result.visits_withdrawn;
    created = result.visits_created;
  });

  revalidatePath(planHref(siteId));

  // A refusal reopens the form, so the reason is read beside it.
  if (failure !== null) redirect(withError(`${planHref(siteId)}?change=manual`, failure));
  redirect(
    `${withDone(planHref(siteId))}&withdrawn=${String(withdrawn)}&created=${String(created)}`,
  );
}

/**
 * A new version from a package in the price list (DECISIONS.md §29).
 *
 * The terms are the template's, read from the API at the moment of the change
 * rather than carried in hidden fields, so a stale page cannot apply an old
 * price. It is still an ordinary change: upgrade-only, with notice, decided by
 * the server.
 */
async function fromTemplate(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  const templateId = textField(formData, 'template_id');
  let withdrawn = 0;
  let created = 0;
  let retired = false;

  const failure = await runAction(async () => {
    const client = serverApiClient();
    const template = (await listPlanTemplates(client)).find(
      (candidate) => candidate.id === templateId && candidate.is_active,
    );
    if (template === undefined) {
      // Retired or removed since the page was drawn.
      retired = true;
      return;
    }
    const result = await changeSitePlan(client, siteId, {
      plan_type: 'standard',
      based_on_template_id: template.id,
      visits_per_month: template.visits_per_month,
      hours_per_visit: template.hours_per_visit,
      monthly_price: template.monthly_price,
      sos_hourly_rate: template.sos_hourly_rate,
      min_visits_guaranteed: null,
      discount_notes: optionalTextField(formData, 'discount_notes'),
      valid_from: textField(formData, 'valid_from'),
      change_reason: optionalTextField(formData, 'change_reason') ?? `מסלול ${template.name}`,
      ...patternFrom(formData, {
        visitsPerMonth: template.visits_per_month,
        hoursPerVisit: template.hours_per_visit,
        validFrom: textField(formData, 'valid_from'),
      }),
    });
    withdrawn = result.visits_withdrawn;
    created = result.visits_created;
  });

  revalidatePath(planHref(siteId));

  if (retired) redirect(withError(`${planHref(siteId)}?change=template`, 'NOT_FOUND'));
  if (failure !== null) redirect(withError(`${planHref(siteId)}?change=template`, failure));
  redirect(
    `${withDone(planHref(siteId))}&withdrawn=${String(withdrawn)}&created=${String(created)}`,
  );
}

async function freeze(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  let withdrawn = 0;
  let created = 0;

  const failure = await runAction(async () => {
    const result = await freezeSitePlan(serverApiClient(), siteId, {
      valid_from: textField(formData, 'valid_from'),
      // Left empty on purpose: the server takes half the current price. The
      // interface must not compute that itself.
      monthly_price: optionalMoneyField(formData, 'monthly_price'),
      min_visits_guaranteed:
        textField(formData, 'min_visits_guaranteed') === ''
          ? null
          : Number(textField(formData, 'min_visits_guaranteed')),
      change_reason: optionalTextField(formData, 'change_reason'),
    });
    withdrawn = result.visits_withdrawn;
    created = result.visits_created;
  });

  revalidatePath(planHref(siteId));

  if (failure !== null) redirect(withError(`${planHref(siteId)}?change=freeze`, failure));
  redirect(
    `${withDone(planHref(siteId))}&withdrawn=${String(withdrawn)}&created=${String(created)}`,
  );
}

/**
 * "יצירת ביקורים" for this site (round 2c item 2): fills the rolling
 * half-year from the site's own pattern. Safe to run twice (Doc 2 §11) —
 * the generator is deterministic, so a second run creates nothing and
 * reports zero.
 */
async function generateForSite(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  let created = 0;

  const failure = await runAction(async () => {
    const result = await generateVisits(serverApiClient(), { site_id: siteId });
    created = result.visits_created;
  });

  revalidatePath(planHref(siteId));
  revalidatePath('/scheduling');

  if (failure !== null) redirect(withError(`${planHref(siteId)}?generate=1`, failure));
  redirect(`${planHref(siteId)}?done=generated&created=${String(created)}`);
}

export default async function PlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{
    error?: string;
    done?: string;
    withdrawn?: string;
    created?: string;
    change?: string;
    generate?: string;
  }>;
}) {
  const { siteId } = await params;
  const { error, done, withdrawn, created, change: changeStep, generate } = await searchParams;
  const client = serverApiClient();
  const actor = await currentActor();
  const mayChange = hasRole(actor, ['owner_admin', 'office_staff']);
  // One step at a time (round 2c): which of the three change forms is open,
  // or the generation confirmation.
  const openStep = mayChange
    ? changeStep === 'template' || changeStep === 'manual' || changeStep === 'freeze'
      ? changeStep
      : generate === '1'
        ? 'generate'
        : null
    : null;

  try {
    const [site, plan, templates] = await Promise.all([
      getSite(client, siteId),
      getSitePlan(client, siteId),
      mayChange ? listPlanTemplates(client) : Promise.resolve([] as PlanTemplate[]),
    ]);
    const offered = templates.filter((template) => template.is_active);

    // The status is the server's, from the one rule (valid_from <= today <
    // valid_to); a null valid_to only means no end date has been set.
    const historyColumns: readonly Column<SitePlan>[] = [
      { header: 'מצב', cell: (version) => versionStatusLabel(version) },
      { header: 'בתוקף מ־', cell: (version) => formatDate(version.valid_from) },
      {
        header: 'בתוקף עד',
        cell: (version) =>
          version.valid_to === null ? versionEndLabel(version) : formatDate(version.valid_to),
      },
      { header: 'סוג', cell: (version) => (version.plan_type === 'frozen' ? 'מוקפא' : 'רגיל') },
      {
        header: 'ביקורים בחודש',
        cell: (version) => String(version.visits_per_month),
        numeric: true,
      },
      { header: 'שעות לביקור', cell: (version) => version.hours_per_visit, numeric: true },
      {
        header: 'מחיר חודשי',
        cell: (version) => formatMoney(version.monthly_price),
        numeric: true,
      },
      {
        header: 'דמי קריאת חירום',
        cell: (version) => formatMoney(version.sos_hourly_rate),
        numeric: true,
      },
      { header: 'סיבה', cell: (version) => orDash(version.change_reason) },
    ];

    const current = plan.current;
    const upcoming = plan.upcoming;
    /*
     * The change form starts from the latest version agreed — the one a new
     * change follows and is checked against (upgrade-only) — which is the
     * upcoming one while a change is on notice, and the current one otherwise.
     * History is newest first.
     */
    const latest = plan.history[0] ?? null;
    // No weekly pattern yet: the change forms ask for the visit day and hour.
    const needsPattern = plan.patterns.length === 0;
    const patternFields = needsPattern ? (
      <>
        <Note>
          לסניף עוד אין יום ושעה קבועים לביקורים. בלעדיהם לא נוצרים ביקורים מתגלגלים — בחרו אותם
          כאן.
        </Note>
        <SelectField
          name="visit_day"
          label="יום הביקור הקבוע"
          required
          defaultValue="0"
          options={VISIT_DAYS.map((day) => ({ value: String(day.value), label: day.label }))}
        />
        <TimeField
          name="visit_time"
          label="שעת הביקור"
          required
          defaultValue={DEFAULT_VISIT_START}
        />
      </>
    ) : null;

    return (
      <>
        <PageHeader
          title={`מסלול · ${site.name}`}
          description={`${site.customer_name} · ${site.address}`}
          backHref={`/customers/${siteId}`}
          backLabel="חזרה לכרטיס הסניף"
          actions={<RowLink href={`/scheduling?site_id=${siteId}`} label="הביקורים של הסניף" />}
        />

        <FormError code={error} />
        <FormSuccess
          message={
            done === '1'
              ? `המסלול עודכן. בוטלו ${withdrawn ?? '0'} ביקורים עתידיים ונוצרו ${created ?? '0'} חדשים.`
              : done === 'generated'
                ? `יצירת הביקורים הסתיימה. נוצרו ${created ?? '0'} ביקורים לסניף.`
                : undefined
          }
        />

        <Section title="המסלול בתוקף">
          {current === null ? (
            <Card>
              <p className="text-sm text-muted">
                {upcoming === null ? 'לסניף זה אין מסלול בתוקף.' : 'לסניף זה אין מסלול בתוקף היום.'}
              </p>
            </Card>
          ) : (
            <Card>
              <FieldGrid>
                <Field label="מצב" value={versionStatusLabel(current)} />
                <Field label="סוג" value={current.plan_type === 'frozen' ? 'מוקפא' : 'רגיל'} />
                <Field label="ביקורים בחודש" value={String(current.visits_per_month)} />
                <Field label="שעות לביקור" value={current.hours_per_visit} />
                <Field label="מחיר חודשי" value={formatMoney(current.monthly_price)} />
                <Field
                  label="דמי קריאת חירום"
                  value={
                    current.sos_hourly_rate === null
                      ? 'לא הוגדר — קריאת חירום לא תחויב'
                      : formatMoney(current.sos_hourly_rate)
                  }
                />
                <Field label="בתוקף מ־" value={formatDate(current.valid_from)} />
                <Field label="מינימום ביקורים" value={orDash(current.min_visits_guaranteed)} />
                <Field label="הערות הנחה" value={orDash(current.discount_notes)} />
              </FieldGrid>
            </Card>
          )}
          {upcoming !== null && (
            <div className="mt-3">
              <Note>
                {`${upcomingVersionLine(upcoming, 'plan')}: ${String(upcoming.visits_per_month)} ביקורים בחודש, ${upcoming.hours_per_visit} שעות לביקור, ${formatMoney(upcoming.monthly_price)} לחודש.`}
              </Note>
            </div>
          )}
        </Section>

        {/* The month's balance: actual time of completed visits off the plan's hours (§40). */}
        <QuotaSection siteId={siteId} />

        {mayChange && openStep === null && (
          <Section title="עוד פעולות">
            <NavRows>
              <NavRow
                href={`${planHref(siteId)}?generate=1`}
                title="יצירת ביקורים"
                explanation="מילוי החלון המתגלגל לסניף הזה — חצי שנה קדימה מתבנית הביקורים שלו."
              />
              {offered.length > 0 && (
                <NavRow
                  href={`${planHref(siteId)}?change=template`}
                  title="מסלול מהמחירון"
                  explanation="גרסה חדשה מאחד המסלולים שבמחירון. שדרוג בלבד, עם הודעה מראש."
                />
              )}
              <NavRow
                href={`${planHref(siteId)}?change=manual`}
                title="גרסת מסלול חדשה — ידנית"
                explanation="ביקורים, שעות ומחיר שסוכמו במיוחד. שדרוג בלבד, בהודעה של 30 יום."
              />
              <NavRow
                href={`${planHref(siteId)}?change=freeze`}
                title="הקפאת המסלול"
                explanation="הסניף עובר למסלול מוקפא; בלי מחיר אחר — חצי מהמחיר האחרון."
              />
            </NavRows>
          </Section>
        )}

        {openStep === 'generate' && (
          <Section title="יצירת ביקורים">
            <FormCard
              title="מילוי החלון המתגלגל לסניף"
              description="הביקורים נוצרים מהיום ועד 6 חודשים קדימה, מתבנית הביקורים של המסלול בתוקף. אפשר להריץ שוב בכל עת: הרצה חוזרת אינה יוצרת כפילות ומדווחת אפס."
              action={generateForSite}
            >
              <HiddenField name="site_id" value={siteId} />
              <SubmitButton label="יצירת ביקורים" />
            </FormCard>
            <CancelLink href={planHref(siteId)} />
          </Section>
        )}

        {openStep === 'template' && offered.length > 0 && (
          <Section title="מסלול מהמחירון">
            <FormCard
              title="מסלול מהמחירון"
              description="הביקורים, השעות, המחיר ותעריף החירום נלקחים מהמחירון. שדרוג בלבד, עם הודעה מראש."
              action={fromTemplate}
            >
              <HiddenField name="site_id" value={siteId} />
              <SelectField
                name="template_id"
                label="מסלול"
                required
                defaultValue={latest?.based_on_template_id ?? offered[0]?.id ?? ''}
                options={offered.map((template) => ({
                  value: template.id,
                  label: `${template.name} · ${String(template.visits_per_month)} ביקורים · ${template.hours_per_visit} שעות · ${formatMoney(template.monthly_price)}`,
                }))}
              />
              <DateField name="valid_from" label="בתוקף מתאריך" required />
              {patternFields}
              <TextAreaField name="discount_notes" label="הערות הנחה" rows={2} />
              <TextAreaField name="change_reason" label="סיבת השינוי" rows={2} />
              <SubmitButton label="החלת המסלול" />
            </FormCard>
            <CancelLink href={planHref(siteId)} />
          </Section>
        )}

        {openStep === 'manual' && (
          <Section title="גרסת מסלול חדשה — ידנית">
            <FormCard
              title="גרסת מסלול חדשה — ידנית"
              description="אפשר רק לשדרג, ובהודעה של 30 יום מראש. מהתאריך שבחרתם ייקבעו הביקורים מחדש לפי המסלול החדש."
              action={change}
            >
              <HiddenField name="site_id" value={siteId} />
              <SelectField
                name="plan_type"
                label="סוג המסלול"
                defaultValue={latest?.plan_type ?? 'standard'}
                options={[
                  { value: 'standard', label: 'רגיל' },
                  { value: 'frozen', label: 'מוקפא' },
                ]}
              />
              <NumberField
                name="visits_per_month"
                label="ביקורים בחודש"
                kind="integer"
                required
                defaultValue={latest === null ? '' : String(latest.visits_per_month)}
              />
              <NumberField
                name="hours_per_visit"
                label="שעות לביקור"
                kind="decimal"
                required
                defaultValue={latest?.hours_per_visit ?? ''}
                hint="מספר עשרוני, למשל 2.00"
              />
              <NumberField
                name="monthly_price"
                label="מחיר חודשי"
                kind="decimal"
                required
                defaultValue={formatAmount(latest?.monthly_price)}
                hint="מספר עשרוני בשקלים, למשל 2,400"
              />
              <NumberField
                name="sos_hourly_rate"
                label="דמי קריאת חירום"
                kind="decimal"
                defaultValue={formatAmount(latest?.sos_hourly_rate)}
                hint={`תעריף קריאת החירום הוא גם דמי הקריאה, הכוללים את שעת העבודה הראשונה, וגם המחיר של כל שעה נוספת — לפי הזמן בפועל. התעריפים במחירון: ${SOS_HOURLY_RATE_OPTIONS.join(' · ')}. תעריף מוסכם בתנאי החוזה של הסניף גובר על תעריף המסלול. אם אין תעריף לא כאן ולא בחוזה, קריאת חירום בסניף הזה לא תחויב, ותופיע ברשימת הבעיות של הרצת החיובים.`}
              />
              <NumberField
                name="min_visits_guaranteed"
                label="מינימום ביקורים מובטח"
                kind="integer"
                defaultValue={
                  latest?.min_visits_guaranteed == null ? '' : String(latest.min_visits_guaranteed)
                }
              />
              <DateField name="valid_from" label="בתוקף מתאריך" required />
              {patternFields}
              <TextAreaField name="discount_notes" label="הערות הנחה" rows={2} />
              <TextAreaField name="change_reason" label="סיבת השינוי" rows={2} />
              <SubmitButton label="החלת המסלול" />
            </FormCard>
            <CancelLink href={planHref(siteId)} />
          </Section>
        )}

        {openStep === 'freeze' && (
          <Section title="הקפאת המסלול">
            <FormCard
              title="הקפאת המסלול"
              description="השאירו את המחיר ריק — יחושב חצי ממחיר המסלול האחרון שנקבע (העתידי, אם נקבע כזה). אם סוכם מחיר אחר, כתבו אותו."
              action={freeze}
            >
              <HiddenField name="site_id" value={siteId} />
              <DateField name="valid_from" label="בתוקף מתאריך" required />
              <NumberField
                name="monthly_price"
                label="מחיר חודשי בהקפאה"
                kind="decimal"
                hint="ריק = חצי ממחיר המסלול האחרון שנקבע"
              />
              <NumberField
                name="min_visits_guaranteed"
                label="מינימום ביקורים בהקפאה"
                kind="integer"
                hint="ריק = 2 ביקורים בחודש"
              />
              <TextAreaField name="change_reason" label="סיבת ההקפאה" rows={2} />
              <SubmitButton label="הקפאה" />
            </FormCard>
            <CancelLink href={planHref(siteId)} />
          </Section>
        )}

        <Section
          title="היסטוריית המסלולים"
          description="כל שינוי נשמר כגרסה חדשה; הגרסאות הקודמות נשארות כאן לעיון."
        >
          <DataTable
            columns={historyColumns}
            rows={plan.history}
            rowKey={(version) => version.id}
            empty="לא נרשמו גרסאות מסלול."
          />
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
