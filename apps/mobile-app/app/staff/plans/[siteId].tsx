import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  changeSitePlan,
  freezeSitePlan,
  getSite,
  getSitePlan,
  listPlanTemplates,
} from '@argaman/api-client';
import type {
  PlanChangeResult,
  PlanTemplate,
  SitePlan,
  SitePlanHistory,
  SiteSummary,
} from '@argaman/api-client';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  DEFAULT_VISIT_START,
  VISIT_DAYS,
  upcomingVersionLine,
  versionEndLabel,
  versionStatusLabel,
  visitPatternFor,
} from '@argaman/client-core';
import {
  Button,
  Card,
  Chip,
  DateField,
  Empty,
  Field,
  Note,
  NumberField,
  Row,
  TimeField,
  formatAmount,
  formatIsoDate,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { QuotaBlock } from '@/components/catalog-work';
import {
  PLAN_TYPES,
  PLAN_TYPE_LABELS,
  SOS_HOURLY_RATE_OPTIONS,
  labelFor,
} from '@argaman/shared-types';
import type { PlanType } from '@argaman/shared-types';

import { FilterRow, FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import type { ActionState } from '@/lib/staff';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The plan of one site, and the two ways it may move: the web's
 * `/plans/[siteId]`, on the phone (DECISIONS.md section 18).
 *
 * Neither form decides anything. A change is upgrade-only and takes thirty
 * days' notice; a freeze has its own price rule and its own minimum; a site
 * holds one plan at a time (DECISIONS.md section 14). All of that lives in
 * `business-rules/plans.ts` and is enforced by the API, which also rewrites
 * the visits already generated for the version being replaced and reports how
 * many it withdrew and created. The screen's job is to collect the figures and
 * show the answer, including the refusal when there is one.
 *
 * Money is a decimal string from the field to the API. Nothing here
 * multiplies, halves or rounds a price: the freeze's default of half the
 * current price is computed by the server, which is why the field may simply
 * be left empty.
 */
interface PlanPage {
  site: SiteSummary;
  plan: SitePlanHistory;
  /** The price list's active packages, which fill the change form in one tap. */
  templates: PlanTemplate[];
}

export default function StaffPlanScreen() {
  return (
    <OwnerOnly>
      <PlanDetail />
    </OwnerOnly>
  );
}

function PlanDetail() {
  const { api } = useSession();
  const { siteId } = useLocalSearchParams<{ siteId: string }>();

  const load = useCallback(async (): Promise<PlanPage> => {
    const [site, plan, templates] = await Promise.all([
      getSite(api, siteId),
      getSitePlan(api, siteId),
      listPlanTemplates(api),
    ]);
    return { site, plan, templates: templates.filter((template) => template.is_active) };
  }, [api, siteId]);
  const state = useAsync(load, [api, siteId]);

  // The two actions live above the loader on purpose. A successful change
  // re-reads the plan, and the re-read unmounts the body; the confirmation,
  // with how many visits were withdrawn and created, has to outlive that, as
  // the web's does by carrying the counts through its redirect.
  const change = useAction();
  const freeze = useAction();

  return (
    <Loaded state={state} notFound="הסניף לא נמצא.">
      {(page) => <PlanBody page={page} reload={state.reload} change={change} freeze={freeze} />}
    </Loaded>
  );
}

/** A count typed into a field, or null when it is not a whole number. Never used for money. */
function wholeNumber(value: string): number | null {
  const trimmed = value.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

function countOrDash(value: number | null): string {
  return value === null ? '—' : String(value);
}

/** The web's confirmation line, with the two counts the API reports. */
function outcomeLine(result: PlanChangeResult): string {
  return `המסלול עודכן. בוטלו ${String(result.visits_withdrawn)} ביקורים עתידיים ונוצרו ${String(result.visits_created)} חדשים.`;
}

function PlanBody({
  page,
  reload,
  change,
  freeze,
}: {
  page: PlanPage;
  reload: () => void;
  change: ActionState;
  freeze: ActionState;
}) {
  const router = useRouter();
  const { site, plan } = page;
  const current = plan.current;
  const upcoming = plan.upcoming;
  // The change form starts from the latest version agreed — the one a new
  // change follows and is checked against — which is the upcoming one while a
  // change is on notice. History is newest first.
  const latest = plan.history[0] ?? null;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>מסלול · {site.name}</Text>
      <Text style={styles.hint}>
        {site.customer_name} · {site.address}
      </Text>
      <Button
        label="חזרה לכרטיס הסניף"
        tone="secondary"
        onPress={() => router.push(`/staff/customers/${site.id}`)}
      />
      <Button
        label="הביקורים של הסניף"
        tone="secondary"
        onPress={() => router.push(`/staff/visits?site_id=${site.id}`)}
      />

      <Heading title="המסלול בתוקף" />
      {current === null ? (
        <Card>
          <Text style={styles.hint}>
            {upcoming === null ? 'לסניף זה אין מסלול בתוקף.' : 'לסניף זה אין מסלול בתוקף היום.'}
          </Text>
        </Card>
      ) : (
        <Card>
          <Row label="מצב" value={versionStatusLabel(current)} />
          <Row label="סוג" value={labelFor(PLAN_TYPE_LABELS, current.plan_type)} />
          <Row label="ביקורים בחודש" value={String(current.visits_per_month)} />
          <Row label="שעות לביקור" value={current.hours_per_visit} />
          <Row label="מחיר חודשי" value={formatMoney(current.monthly_price)} />
          <Row
            label="דמי קריאת חירום"
            value={
              current.sos_hourly_rate === null
                ? 'לא הוגדר — קריאת חירום לא תחויב'
                : formatMoney(current.sos_hourly_rate)
            }
          />
          <Row label="בתוקף מ־" value={formatIsoDate(current.valid_from)} />
          <Row label="מינימום ביקורים" value={countOrDash(current.min_visits_guaranteed)} />
          <Row label="הערות הנחה" value={orDash(current.discount_notes)} />
        </Card>
      )}
      {upcoming === null ? null : (
        <Card>
          <Text style={styles.hint}>
            {`${upcomingVersionLine(upcoming, 'plan')}: ${String(upcoming.visits_per_month)} ביקורים בחודש, ${upcoming.hours_per_visit} שעות לביקור, ${formatMoney(upcoming.monthly_price)} לחודש.`}
          </Text>
        </Card>
      )}

      <QuotaBlock siteId={site.id} />

      <Heading title="שינוי המסלול" />
      <ChangeForm
        siteId={site.id}
        current={latest}
        templates={page.templates}
        needsPattern={plan.patterns.length === 0}
        action={change}
        onDone={reload}
      />
      <FreezeForm siteId={site.id} action={freeze} onDone={reload} />

      <Heading
        title="היסטוריית המסלולים"
        description="כל שינוי נשמר כגרסה חדשה; הגרסאות הקודמות נשארות כאן לעיון."
      />
      {plan.history.length === 0 ? (
        <Empty label="לא נרשמו גרסאות מסלול." />
      ) : (
        plan.history.map((version) => <VersionCard key={version.id} version={version} />)
      )}
    </ScrollView>
  );
}

/** One row of the web's history table. */
function VersionCard({ version }: { version: SitePlan }) {
  return (
    <Card>
      {/* The server's status, from the one rule — never read off a null valid_to. */}
      <Row label="מצב" value={versionStatusLabel(version)} />
      <Row label="בתוקף מ־" value={formatIsoDate(version.valid_from)} />
      <Row
        label="בתוקף עד"
        value={
          version.valid_to === null ? versionEndLabel(version) : formatIsoDate(version.valid_to)
        }
      />
      <Row label="סוג" value={labelFor(PLAN_TYPE_LABELS, version.plan_type)} />
      <Row label="ביקורים בחודש" value={String(version.visits_per_month)} />
      <Row label="שעות לביקור" value={version.hours_per_visit} />
      <Row label="מחיר חודשי" value={formatMoney(version.monthly_price)} />
      <Row label="דמי קריאת חירום" value={formatMoney(version.sos_hourly_rate)} />
      <Row label="סיבה" value={orDash(version.change_reason)} />
    </Card>
  );
}

/**
 * A new version of the plan. The fields start from the latest version agreed
 * (`current` here is that one: the version a change follows), as the web's do, so an upgrade is an edit of one or two figures rather than a
 * retyping of all of them — and a package from the price list fills all four
 * terms in one tap (DECISIONS.md §29), recording which package it came from.
 */
function ChangeForm({
  siteId,
  current,
  templates,
  needsPattern,
  action,
  onDone,
}: {
  siteId: string;
  current: SitePlan | null;
  templates: readonly PlanTemplate[];
  /**
   * The site has no weekly pattern yet, so the form asks for the visit day
   * and hour (round 2a, 2026-09-29): a plan without one rolls forward no
   * visits at all, which is what a first plan set here used to do.
   */
  needsPattern: boolean;
  action: ActionState;
  onDone: () => void;
}) {
  const { api } = useSession();
  const [planType, setPlanType] = useState<PlanType>(current?.plan_type ?? 'standard');
  const [visits, setVisits] = useState(current === null ? '' : String(current.visits_per_month));
  const [hours, setHours] = useState(current?.hours_per_visit ?? '');
  const [price, setPrice] = useState(formatAmount(current?.monthly_price));
  const [sosRate, setSosRate] = useState(formatAmount(current?.sos_hourly_rate));
  const [templateId, setTemplateId] = useState<string | null>(
    current?.based_on_template_id ?? null,
  );
  const [minVisits, setMinVisits] = useState(
    current?.min_visits_guaranteed == null ? '' : String(current.min_visits_guaranteed),
  );
  const [validFrom, setValidFrom] = useState('');
  const [discountNotes, setDiscountNotes] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [visitDay, setVisitDay] = useState(0);
  const [visitTime, setVisitTime] = useState(DEFAULT_VISIT_START);

  const visitsCount = wholeNumber(visits);
  const minVisitsCount = wholeNumber(minVisits);
  const canSubmit =
    visitsCount !== null &&
    hours.trim() !== '' &&
    price.trim() !== '' &&
    (minVisits.trim() === '' || minVisitsCount !== null) &&
    isValidIsoDate(validFrom.trim());

  const submit = () => {
    if (visitsCount === null) return;
    action.run(async () => {
      const result = await changeSitePlan(api, siteId, {
        plan_type: planType,
        visits_per_month: visitsCount,
        based_on_template_id: templateId,
        hours_per_visit: hours.trim(),
        monthly_price: normaliseAmount(price),
        sos_hourly_rate: sosRate.trim() === '' ? null : normaliseAmount(sosRate),
        min_visits_guaranteed: minVisitsCount,
        discount_notes: optional(discountNotes),
        valid_from: validFrom.trim(),
        change_reason: optional(changeReason),
        ...(needsPattern
          ? {
              pattern: visitPatternFor({
                visitsPerMonth: visitsCount,
                hoursPerVisit: hours.trim(),
                validFrom: validFrom.trim(),
                dayOfWeek: visitDay,
                startTime: visitTime,
              }),
            }
          : {}),
      });
      onDone();
      return outcomeLine(result);
    });
  };

  return (
    <FormCard
      title="גרסת מסלול חדשה"
      description="אפשר רק לשדרג, ובהודעה של 30 יום מראש. מהתאריך שבחרתם ייקבעו הביקורים מחדש לפי המסלול החדש."
      action={action}
      submitLabel="החלת המסלול"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      {templates.length === 0 ? null : (
        <>
          <Text style={styles.fieldLabel}>מסלול מהמחירון</Text>
          <FilterRow>
            {templates.map((template) => (
              <Chip
                key={template.id}
                label={`${template.name} · ${formatMoney(template.monthly_price)}`}
                active={templateId === template.id}
                disabled={action.busy}
                onPress={() => {
                  setTemplateId(template.id);
                  setPlanType('standard');
                  setVisits(String(template.visits_per_month));
                  setHours(template.hours_per_visit);
                  setPrice(formatAmount(template.monthly_price));
                  setSosRate(formatAmount(template.sos_hourly_rate));
                }}
              />
            ))}
          </FilterRow>
        </>
      )}
      <Text style={styles.fieldLabel}>סוג המסלול</Text>
      <FilterRow>
        {PLAN_TYPES.map((value) => (
          <Chip
            key={value}
            label={PLAN_TYPE_LABELS[value]}
            active={planType === value}
            disabled={action.busy}
            onPress={() => setPlanType(value)}
          />
        ))}
      </FilterRow>
      <NumberField
        label="ביקורים בחודש"
        kind="integer"
        value={visits}
        onChangeText={setVisits}
        editable={!action.busy}
      />
      <NumberField
        label="שעות לביקור (מספר עשרוני, למשל 2.00)"
        kind="decimal"
        value={hours}
        onChangeText={setHours}
        editable={!action.busy}
      />
      <NumberField
        label="מחיר חודשי (מספר עשרוני בשקלים, למשל 2,400)"
        kind="decimal"
        value={price}
        onChangeText={setPrice}
        editable={!action.busy}
      />
      <NumberField
        label="דמי קריאת חירום"
        kind="decimal"
        value={sosRate}
        onChangeText={setSosRate}
        editable={!action.busy}
      />
      <Text style={styles.hint}>
        {`תעריף קריאת החירום הוא גם דמי הקריאה, הכוללים את שעת העבודה הראשונה, וגם המחיר של כל שעה נוספת — לפי הזמן בפועל. התעריפים במחירון: ${SOS_HOURLY_RATE_OPTIONS.join(' · ')}. תעריף מוסכם בתנאי החוזה של הסניף גובר על תעריף המסלול. אם אין תעריף לא כאן ולא בחוזה, קריאת חירום בסניף הזה לא תחויב, ותופיע ברשימת הבעיות של הרצת החיובים.`}
      </Text>
      <NumberField
        label="מינימום ביקורים מובטח"
        kind="integer"
        value={minVisits}
        onChangeText={setMinVisits}
        editable={!action.busy}
      />
      <DateField
        label="בתוקף מתאריך"
        value={validFrom}
        onChange={setValidFrom}
        editable={!action.busy}
      />
      {needsPattern ? (
        <>
          <Note>
            לסניף עוד אין יום ושעה קבועים לביקורים. בלעדיהם לא נוצרים ביקורים מתגלגלים — בחרו אותם
            כאן.
          </Note>
          <Text style={styles.fieldLabel}>יום הביקור הקבוע</Text>
          <FilterRow>
            {VISIT_DAYS.map((day) => (
              <Chip
                key={day.value}
                label={day.label}
                active={visitDay === day.value}
                disabled={action.busy}
                onPress={() => setVisitDay(day.value)}
              />
            ))}
          </FilterRow>
          <TimeField
            label="שעת הביקור"
            value={visitTime}
            onChange={setVisitTime}
            editable={!action.busy}
          />
        </>
      ) : null}
      <Field
        label="הערות הנחה"
        value={discountNotes}
        onChangeText={setDiscountNotes}
        multiline
        editable={!action.busy}
      />
      <Field
        label="סיבת השינוי"
        value={changeReason}
        onChangeText={setChangeReason}
        multiline
        editable={!action.busy}
      />
    </FormCard>
  );
}

/**
 * A freeze. The price is left empty on purpose: the server takes half the
 * current price, and the interface must not compute that itself.
 */
function FreezeForm({
  siteId,
  action,
  onDone,
}: {
  siteId: string;
  action: ActionState;
  onDone: () => void;
}) {
  const { api } = useSession();
  const [validFrom, setValidFrom] = useState('');
  const [price, setPrice] = useState('');
  const [minVisits, setMinVisits] = useState('');
  const [changeReason, setChangeReason] = useState('');

  const minVisitsCount = wholeNumber(minVisits);
  const canSubmit =
    isValidIsoDate(validFrom.trim()) && (minVisits.trim() === '' || minVisitsCount !== null);

  const submit = () => {
    action.run(async () => {
      const result = await freezeSitePlan(api, siteId, {
        valid_from: validFrom.trim(),
        monthly_price: price.trim() === '' ? null : normaliseAmount(price),
        min_visits_guaranteed: minVisitsCount,
        change_reason: optional(changeReason),
      });
      onDone();
      return outcomeLine(result);
    });
  };

  return (
    <FormCard
      title="הקפאת המסלול"
      description="השאירו את המחיר ריק — יחושב חצי ממחיר המסלול האחרון שנקבע (העתידי, אם נקבע כזה). אם סוכם מחיר אחר, כתבו אותו."
      action={action}
      submitLabel="הקפאה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <DateField
        label="בתוקף מתאריך"
        value={validFrom}
        onChange={setValidFrom}
        editable={!action.busy}
      />
      <NumberField
        label="מחיר חודשי בהקפאה (ריק = חצי ממחיר המסלול האחרון שנקבע)"
        kind="decimal"
        value={price}
        onChangeText={setPrice}
        editable={!action.busy}
      />
      <NumberField
        label="מינימום ביקורים בהקפאה (ריק = 2 ביקורים בחודש)"
        kind="integer"
        value={minVisits}
        onChangeText={setMinVisits}
        editable={!action.busy}
      />
      <Field
        label="סיבת ההקפאה"
        value={changeReason}
        onChangeText={setChangeReason}
        multiline
        editable={!action.busy}
      />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  fieldLabel: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
