import { getSiteContractTerms } from '@argaman/api-client';
import type { ContractTerms } from '@argaman/api-client';
import {
  describeServiceWindow,
  upcomingVersionLine,
  versionPeriodLabel,
  versionStatusLabel,
} from '@argaman/client-core';

import {
  CheckboxField,
  DataTable,
  DateField,
  Field,
  FieldGrid,
  FormCard,
  HiddenField,
  Note,
  NumberField,
  Section,
  SubmitButton,
  TextAreaField,
  TextField,
  TimeField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { createContractTermsAction } from '@/lib/catalog-work-actions';
import { formatDate, formatMoney, orDash } from '@/lib/format';

/**
 * A site's contract terms — management only (DECISIONS.md section 37).
 *
 * The weekly service window, night coverage and the agreed SOS rate. Each
 * field may be empty, and empty means the price list or the default window,
 * never zero. A new version closes the one in force; a version is never
 * edited. An emergency call keeps the version it was opened under.
 */

const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'] as const;
const FRIDAY = 5;
const DEFAULT_WINDOW = [0, 1, 2, 3, 4].map(() => ({ open: '07:00', close: '21:00' }));

function windowText(terms: Pick<ContractTerms, 'service_schedule' | 'night_coverage'>): string {
  const schedule = terms.service_schedule ?? [...DEFAULT_WINDOW, null, null];
  const text = describeServiceWindow({ schedule, night_coverage: terms.night_coverage });
  return terms.service_schedule === null ? `${text} (ברירת המחדל)` : text;
}

export async function ContractTermsSection({ siteId, back }: { siteId: string; back: string }) {
  const terms = await getSiteContractTerms(serverApiClient(), siteId).catch(() => null);
  if (terms === null) return null;

  const current = terms.current;
  // The form starts from the latest version agreed — the one a new version
  // follows and closes — which is the upcoming one while one is scheduled.
  // Versions are newest first.
  const latest = terms.versions[0] ?? null;
  const columns: readonly Column<ContractTerms>[] = [
    // The status is the server's, from the one rule (valid_from <= today <
    // valid_to); an open-ended version is not "today" until it has started.
    { header: 'מצב', cell: (version) => versionStatusLabel(version) },
    { header: 'תקופה', cell: (version) => versionPeriodLabel(version) },
    { header: 'חלון שירות', cell: (version) => windowText(version) },
    {
      header: 'תעריף SOS מוסכם',
      cell: (version) =>
        version.agreed_sos_rate === null ? 'לפי המסלול' : formatMoney(version.agreed_sos_rate),
    },
    { header: 'נקבע על ידי', cell: (version) => orDash(version.created_by_name) },
    { header: 'סיבת שינוי', cell: (version) => orDash(version.change_reason) },
  ];

  return (
    <Section
      title="תנאי חוזה"
      description="חלון השירות של הסניף, כיסוי לילה ותעריף קריאת חירום מוסכם. שדה ריק = המחירון וברירת המחדל, לא אפס. להנהלה בלבד."
    >
      <FieldGrid>
        <Field
          label="חלון שירות"
          value={
            current === null
              ? windowText({ service_schedule: null, night_coverage: false })
              : windowText(current)
          }
        />
        <Field
          label="כיסוי לילה"
          value={current?.night_coverage === true ? 'כן — כל שעות היממה בימי השירות' : 'לא'}
        />
        <Field
          label="תעריף SOS"
          value={
            current?.agreed_sos_rate == null
              ? 'לפי המסלול'
              : `${formatMoney(current.agreed_sos_rate)} — מוסכם, גובר על המסלול`
          }
        />
        <Field
          label="בתוקף מאז"
          value={current === null ? 'אין תנאי חוזה בתוקף' : formatDate(current.valid_from)}
        />
      </FieldGrid>
      {terms.upcoming !== null && (
        <div className="mt-3">
          <Note>{`${upcomingVersionLine(terms.upcoming, 'terms')}.`}</Note>
        </div>
      )}

      {terms.versions.length > 0 && (
        <div className="mt-3">
          <DataTable
            columns={columns}
            rows={terms.versions}
            rowKey={(version) => version.id}
            empty="אין גרסאות."
          />
        </div>
      )}

      <div className="mt-3">
        <FormCard
          title="גרסה חדשה של תנאי החוזה"
          description="הגרסה האחרונה נסגרת ביום שהחדשה מתחילה. תקלות וקריאות חירום שכבר נפתחו נשארות בתנאים שבהם נפתחו."
          action={createContractTermsAction}
        >
          <HiddenField name="back" value={back} />
          <HiddenField name="site_id" value={siteId} />
          <ContractTermsFields latest={latest} />
          <DateField name="valid_from" label="בתוקף מתאריך" required />
          <TextField name="change_reason" label="סיבת השינוי" />
          <TextAreaField name="notes" label="הערות" rows={2} />
          <SubmitButton label="שמירת גרסה חדשה" />
        </FormCard>
      </div>
    </Section>
  );
}

/** A day open to the end of the day: the one closing hour a time box cannot show. */
function endsAtMidnight(schedule: ContractTerms['service_schedule'], day: number): boolean {
  return schedule?.[day]?.close === '24:00';
}

/**
 * The terms themselves: the weekly window day by day, night coverage and the
 * agreed SOS rate. Shared by the version form above and the set-up wizard's
 * plan step (round 2a item 9), which read them with one parser
 * (`contractTermsFromForm`, lib/catalog-work-actions.ts).
 */
export function ContractTermsFields({
  latest,
}: {
  latest: Pick<ContractTerms, 'service_schedule' | 'night_coverage' | 'agreed_sos_rate'> | null;
}) {
  const schedule = latest?.service_schedule ?? null;
  return (
    <>
      <CheckboxField
        name="default_schedule"
        value="1"
        defaultChecked={schedule === null}
        label="חלון ברירת המחדל: ראשון עד חמישי, 07:00–21:00 (הימים שלמטה לא ייקראו)"
      />
      <div className="grid gap-2 sm:grid-cols-2">
        {DAYS.map((name, day) =>
          day === FRIDAY ? (
            <Note key={name}>שישי — סגור תמיד. ארגמן אינה עובדת ביום שישי.</Note>
          ) : (
            <div key={name} className="flex flex-wrap items-end gap-2">
              <CheckboxField
                name={`day_${String(day)}_open`}
                value="1"
                defaultChecked={schedule === null ? day <= 4 : (schedule[day] ?? null) !== null}
                label={name}
              />
              <TimeField
                name={`day_${String(day)}_from`}
                label="משעה"
                defaultValue={schedule?.[day]?.open ?? '07:00'}
              />
              {/*
               * The hours are picked, never typed (owner instruction, round 2a
               * item 5, 2026-09-29). A time box stops at 23:59, so the end of
               * the day is its own checkbox, read back as the same '24:00'
               * the box used to take typed (`contractTermsFromForm`).
               */}
              <TimeField
                name={`day_${String(day)}_to`}
                label="עד שעה"
                defaultValue={
                  endsAtMidnight(schedule, day) ? '' : (schedule?.[day]?.close ?? '21:00')
                }
              />
              <CheckboxField
                name={`day_${String(day)}_to_end`}
                value="1"
                defaultChecked={endsAtMidnight(schedule, day)}
                label="עד סוף היום (24:00)"
              />
            </div>
          ),
        )}
      </div>
      <CheckboxField
        name="night_coverage"
        value="1"
        defaultChecked={latest?.night_coverage === true}
        label="כיסוי לילה: ימי השירות מכוסים כל שעות היממה (קריאת לילה רגילה, התחייבות מרגע הפתיחה)"
      />
      <NumberField
        name="agreed_sos_rate"
        label="תעריף קריאת חירום מוסכם (₪ לפני מע״מ)"
        kind="decimal"
        defaultValue={latest?.agreed_sos_rate ?? ''}
        hint="ריק = תעריף המסלול. התעריף הוא גם דמי הקריאה (כולל שעה ראשונה) וגם המחיר לכל שעה נוספת."
      />
    </>
  );
}
