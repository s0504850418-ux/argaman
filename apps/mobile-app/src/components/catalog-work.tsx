import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import {
  cancelSurcharge,
  createSiteContractTerms,
  decideSosBilling,
  decideSurchargeAsCustomer,
  getMaintenanceCatalog,
  getSiteContractTerms,
  getSiteQuota,
  getSosArrivalCommitment,
  listSurcharges,
  recordSurchargeDecision,
  requestSurcharge,
  setTicketTier,
} from '@argaman/api-client';
import type {
  ContractTerms,
  ServiceDay,
  SosArrivalCommitment,
  SosSummary,
  SurchargeApplication,
  TicketSummary,
} from '@argaman/api-client';
import { businessLocalToInstant } from '@argaman/business-rules';
import {
  commitmentText,
  describeServiceWindow,
  upcomingVersionLine,
  versionPeriodLabel,
  versionStatusLabel,
} from '@argaman/client-core';
import { TIER_QUOTA_FALLBACK_MINUTES } from '@argaman/shared-types';
import {
  ActionRow,
  Badge,
  Card,
  Chip,
  DateField,
  Field,
  Note,
  NumberField,
  Row,
  TimeField,
  formatInstant,
  formatIsoDate,
  formatMinutes,
  formatMoney,
  formatMonth,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_BILLING_STATUS_LABELS,
  SURCHARGE_CHANNEL_LABELS,
  SURCHARGE_STATUS_LABELS,
  employeePermissionScope,
  labelFor,
} from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import { FilterRow, FormCard, Heading, Picker } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * How a block's form presents its entry (round 2b item 10): 'open', the
 * always-open FormCard the field screens keep, or 'row' — the entity
 * template's ActionRow, whose press opens the same form beneath it. One
 * form per entry either way; nothing about the submit changes.
 */
export type BlockEntry = 'open' | 'row';

/** An ActionRow whose press opens the given form right below it. */
function RowEntry({
  title,
  explanation,
  children,
}: {
  title: string;
  explanation: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return open ? (
    <>{children}</>
  ) : (
    <ActionRow title={title} explanation={explanation} onPress={() => setOpen(true)} />
  );
}
/**
 * The phone's half of DECISIONS.md sections 37–40, from the same endpoints
 * and rules as the web (the §18 mirror rule): the quota ledger, a site's
 * contract terms, the commitment before sending a call, management's
 * decision on a call closed without a departure, a ticket against the
 * catalog, and surcharges approved before the work.
 */

// ---------------------------------------------------------------------------
// The quota ledger.
// ---------------------------------------------------------------------------

export function QuotaBlock({
  siteId,
  showEntries = true,
}: {
  siteId: string;
  showEntries?: boolean;
}) {
  const { api } = useSession();
  const load = useCallback(() => getSiteQuota(api, siteId).catch(() => null), [api, siteId]);
  const state = useAsync(load, [api, siteId]);
  const ledger = state.data ?? null;
  if (ledger === null) return null;
  const remaining = ledger.remaining_minutes;

  return (
    <>
      <Heading
        title={`שעות במסלול · ${formatMonth(ledger.period_start)}`}
        description="זמן העבודה של כל ביקור שהסתיים נרשם על חשבון שעות המסלול. השעה בקטלוג היא הערכה לתכנון בלבד."
      />
      {ledger.granted_minutes === null ? (
        <Note>לא היה מסלול בתוקף בראשון לחודש, ולכן אין שעות מסלול לחודש הזה.</Note>
      ) : (
        <Card>
          <Row
            label="שעות במסלול החודש"
            value={`${formatMinutes(ledger.granted_minutes)} · נוצלו: ${formatMinutes(ledger.used_minutes)}`}
          />
          <Row
            label="יתרה"
            value={
              remaining === null
                ? '—'
                : remaining >= 0
                  ? formatMinutes(remaining)
                  : `מעבר לשעות המסלול: ${formatMinutes(-remaining)}`
            }
          />
        </Card>
      )}
      {showEntries
        ? ledger.entries.map((entry) => (
            <Card key={entry.visit_id}>
              <Row label="ביקור" value={formatIsoDate(entry.scheduled_date)} />
              <Row label="נרשם על חשבון המסלול" value={formatMinutes(entry.minutes)} />
              <Row label="מתוכנן" value={formatMinutes(entry.planned_minutes)} />
            </Card>
          ))
        : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// A site's contract terms — management only.
// ---------------------------------------------------------------------------

const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'] as const;
const FRIDAY = 5;
const DEFAULT_SCHEDULE: (ServiceDay | null)[] = [
  ...[0, 1, 2, 3, 4].map(() => ({ open: '07:00', close: '21:00' })),
  null,
  null,
];

export function ContractTermsBlock({
  siteId,
  entry = 'open',
}: {
  siteId: string;
  entry?: BlockEntry;
}) {
  const { api } = useSession();
  const load = useCallback(
    () => getSiteContractTerms(api, siteId).catch(() => null),
    [api, siteId],
  );
  const state = useAsync(load, [api, siteId]);
  const terms = state.data ?? null;
  if (terms === null) return null;
  const current = terms.current;
  // The form starts from the latest version agreed — the one a new version
  // follows and closes — which is the upcoming one while one is scheduled.
  const latest = terms.versions[0] ?? null;

  return (
    <>
      <Heading
        title="תנאי חוזה"
        description="חלון השירות, כיסוי לילה ותעריף קריאת חירום מוסכם. שדה ריק = המחירון וברירת המחדל, לא אפס. להנהלה בלבד."
      />
      <Card>
        <Row
          label="חלון שירות"
          value={windowText(current?.service_schedule ?? null, current?.night_coverage ?? false)}
        />
        <Row label="כיסוי לילה" value={current?.night_coverage === true ? 'כן' : 'לא'} />
        <Row
          label="תעריף SOS"
          value={
            current?.agreed_sos_rate == null
              ? 'לפי המסלול'
              : `${formatMoney(current.agreed_sos_rate)} — מוסכם, גובר על המסלול`
          }
        />
        <Row
          label="בתוקף מאז"
          value={current === null ? 'אין תנאי חוזה בתוקף' : formatIsoDate(current.valid_from)}
        />
      </Card>
      {terms.upcoming === null ? null : (
        <Note>{`${upcomingVersionLine(terms.upcoming, 'terms')}.`}</Note>
      )}
      {terms.versions.map((version) => (
        <Card key={version.id}>
          {/* The server's status, from the one rule — never read off a null valid_to. */}
          <Row label="מצב" value={versionStatusLabel(version)} />
          <Row label="תקופה" value={versionPeriodLabel(version)} />
          <Row label="חלון" value={windowText(version.service_schedule, version.night_coverage)} />
          <Row
            label="תעריף"
            value={
              version.agreed_sos_rate === null ? 'לפי המסלול' : formatMoney(version.agreed_sos_rate)
            }
          />
          <Row label="נקבע על ידי" value={orDash(version.created_by_name)} />
        </Card>
      ))}
      <MaybeRow
        entry={entry}
        title="גרסה חדשה של תנאי החוזה"
        explanation="הגרסה הנוכחית נסגרת ביום שהחדשה מתחילה · להנהלה בלבד"
      >
        <ContractTermsForm
          key={latest?.id ?? 'none'}
          siteId={siteId}
          current={latest}
          onSaved={state.reload}
        />
      </MaybeRow>
    </>
  );
}

function windowText(schedule: (ServiceDay | null)[] | null, nightCoverage: boolean): string {
  return (
    describeServiceWindow({
      schedule: schedule ?? DEFAULT_SCHEDULE,
      night_coverage: nightCoverage,
    }) + (schedule === null ? ' (ברירת המחדל)' : '')
  );
}

function ContractTermsForm({
  siteId,
  current,
  onSaved,
}: {
  siteId: string;
  current: ContractTerms | null;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const save = useAction();
  const [useDefault, setUseDefault] = useState(current?.service_schedule == null);
  const [days, setDays] = useState<(ServiceDay | null)[]>(
    current?.service_schedule ?? DEFAULT_SCHEDULE,
  );
  const [night, setNight] = useState(current?.night_coverage ?? false);
  const [rate, setRate] = useState(current?.agreed_sos_rate ?? '');
  const [validFrom, setValidFrom] = useState('');
  const [reason, setReason] = useState('');

  const setDay = (day: number, next: ServiceDay | null) =>
    setDays((previous) => previous.map((value, index) => (index === day ? next : value)));

  return (
    <FormCard
      title="גרסה חדשה של תנאי החוזה"
      description="הגרסה הנוכחית נסגרת ביום שהחדשה מתחילה. קריאות שכבר נפתחו נשארות בתנאים שבהם נפתחו."
      action={save}
      submitLabel="שמירת גרסה חדשה"
      disabled={!/^\d{4}-\d{2}-\d{2}$/.test(validFrom.trim())}
      onSubmit={() => {
        save.run(async () => {
          await createSiteContractTerms(api, siteId, {
            service_schedule: useDefault
              ? null
              : days.map((day, index) => (index === FRIDAY ? null : day)),
            night_coverage: night,
            agreed_sos_rate: optional(rate.replace(/,/g, '')),
            valid_from: validFrom.trim(),
            change_reason: optional(reason),
          });
          onSaved();
        }, 'הגרסה נשמרה.');
      }}
    >
      <FilterRow>
        <Chip
          label="חלון ברירת המחדל (א׳–ה׳ 07:00–21:00)"
          active={useDefault}
          onPress={() => setUseDefault(true)}
        />
        <Chip label="לוח משלו" active={!useDefault} onPress={() => setUseDefault(false)} />
      </FilterRow>
      {useDefault
        ? null
        : DAYS.map((name, day) =>
            day === FRIDAY ? (
              <Text key={name} style={styles.hint}>
                שישי — סגור תמיד. ארגמן אינה עובדת ביום שישי.
              </Text>
            ) : (
              <View key={name} style={styles.dayRow}>
                <Chip
                  label={days[day] == null ? `${name}: סגור` : `${name}: פתוח`}
                  active={days[day] != null}
                  onPress={() =>
                    setDay(day, days[day] == null ? { open: '07:00', close: '21:00' } : null)
                  }
                />
                {days[day] == null ? null : (
                  <>
                    <TimeField
                      label="משעה"
                      value={days[day]?.open ?? ''}
                      onChange={(open) => setDay(day, { open, close: days[day]?.close ?? '21:00' })}
                    />
                    {/*
                     * The hours are picked, never typed (owner instruction,
                     * round 2a item 5, 2026-09-29). A clock picker stops at
                     * 23:59, so the end of the day is its own choice: the chip
                     * writes the same '24:00' the box used to take typed.
                     */}
                    <TimeField
                      label="עד שעה"
                      value={days[day]?.close ?? ''}
                      onChange={(close) => setDay(day, { open: days[day]?.open ?? '07:00', close })}
                    />
                    <Chip
                      label="עד סוף היום (24:00)"
                      active={days[day]?.close === '24:00'}
                      onPress={() =>
                        setDay(day, { open: days[day]?.open ?? '07:00', close: '24:00' })
                      }
                    />
                  </>
                )}
              </View>
            ),
          )}
      <FilterRow>
        <Chip label="בלי כיסוי לילה" active={!night} onPress={() => setNight(false)} />
        <Chip label="כיסוי לילה: כל שעות היממה" active={night} onPress={() => setNight(true)} />
      </FilterRow>
      <NumberField
        label="תעריף קריאת חירום מוסכם (₪ לפני מע״מ, ריק = המסלול)"
        kind="decimal"
        value={rate}
        onChangeText={setRate}
      />
      <DateField label="בתוקף מתאריך" value={validFrom} onChange={setValidFrom} />
      <Field label="סיבת השינוי" value={reason} onChangeText={setReason} />
    </FormCard>
  );
}

// ---------------------------------------------------------------------------
// The commitment before sending a call.
// ---------------------------------------------------------------------------

/** The commitment for a call opened now at the site, and the catalog's reasons. */
export function useSosCommitment(siteId: string | null): SosArrivalCommitment | null {
  const { api } = useSession();
  const load = useCallback(
    () =>
      siteId === null
        ? Promise.resolve(null)
        : getSosArrivalCommitment(api, siteId).catch(() => null),
    [api, siteId],
  );
  const state = useAsync(load, [api, siteId]);
  return state.data ?? null;
}

export function SosCommitmentNotice({ preview }: { preview: SosArrivalCommitment | null }) {
  if (preview === null) return null;
  const text = commitmentText(preview, (iso) => formatInstant(iso));
  return (
    <Note>
      {text.headline}
      {text.detail === null ? '' : ` ${text.detail}`}
    </Note>
  );
}

export function SosReasonPicker({
  preview,
  value,
  onChange,
}: {
  preview: SosArrivalCommitment | null;
  value: string | null;
  onChange: (next: string | null) => void;
}) {
  const reasons = preview?.reasons ?? [];
  if (reasons.length === 0) return null;
  return (
    <Picker
      label="סיבת הקריאה (לא חובה)"
      options={reasons.map((reason) => ({ value: reason.id, label: reason.name }))}
      value={value}
      onChange={onChange}
      emptyLabel="לא צוינה"
    />
  );
}

// ---------------------------------------------------------------------------
// Management's decision on a call closed without a departure (§39).
// ---------------------------------------------------------------------------

export function SosBillingBlock({ call, reload }: { call: SosSummary; reload: () => void }) {
  const { api, actor } = useSession();
  const bill = useAction();
  const waive = useAction();
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [reason, setReason] = useState('');
  const [waiveReason, setWaiveReason] = useState('');

  const status = call.billing_status ?? 'not_applicable';
  const isOwner = actor?.actor_type === 'employee' && actor.role === 'owner_admin';

  return (
    <>
      {status === 'not_applicable' ? null : (
        <Row label="חיוב" value={labelFor(SOS_BILLING_STATUS_LABELS, status)} />
      )}
      {status !== 'awaiting_management_decision' ? null : (
        <>
          <Note>
            הקריאה נסגרה בלי חתימת יציאה, ולכן אינה מחויבת לבד. הגעה ב־
            {formatInstant(call.technician_arrived_at)}, סגירה ב־{formatInstant(call.resolved_at)}.
            שעת הסגירה היא פעולה מנהלית ואינה נחשבת זמן עבודה.
          </Note>
          {isOwner ? (
            <>
              <FormCard
                title="חיוב עד מועד יציאה"
                description="המועד שממנו מחושב החיוב: בין ההגעה לסגירה, שעון ישראל. החיוב מופק מיד."
                action={bill}
                submitLabel="חיוב עד המועד הזה"
                disabled={
                  !/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ||
                  !/^([01]\d|2[0-3]):[0-5]\d$/.test(time.trim()) ||
                  reason.trim() === ''
                }
                onSubmit={() => {
                  const [hour, minute] = time.trim().split(':').map(Number) as [number, number];
                  bill.run(async () => {
                    await decideSosBilling(api, call.id, {
                      decision: 'bill',
                      departed_at: businessLocalToInstant(
                        date.trim() as IsoDate,
                        hour,
                        minute,
                      ).toISOString(),
                      reason: reason.trim(),
                    });
                    reload();
                  }, 'החיוב הופק.');
                }}
              >
                <DateField label="תאריך היציאה" value={date} onChange={setDate} />
                <TimeField label="שעת היציאה" value={time} onChange={setTime} />
                <Field
                  label="על מה ההחלטה מבוססת"
                  value={reason}
                  onChangeText={setReason}
                  multiline
                />
              </FormCard>
              <FormCard
                title="ללא חיוב"
                description="הקריאה לא תחויב. הסיבה נרשמת ביומן הקריאה."
                action={waive}
                submitLabel="החלטה: ללא חיוב"
                tone="danger"
                disabled={waiveReason.trim() === ''}
                onSubmit={() => {
                  waive.run(async () => {
                    await decideSosBilling(api, call.id, {
                      decision: 'waive',
                      reason: waiveReason.trim(),
                    });
                    reload();
                  }, 'ההחלטה נרשמה.');
                }}
              >
                <Field label="הסיבה" value={waiveReason} onChangeText={setWaiveReason} multiline />
              </FormCard>
            </>
          ) : null}
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// A ticket against the catalog (§40).
// ---------------------------------------------------------------------------

export function hoursToMinutes(hours: string | null | undefined): number | null {
  if (hours == null) return null;
  const [whole, fraction = '0'] = hours.split('.');
  return Math.round(
    ((Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2))) * 60) / 100,
  );
}

export function TicketCatalogBlock({
  ticket,
  mayPlan,
  reload,
  entry = 'open',
}: {
  ticket: TicketSummary;
  mayPlan: boolean;
  reload: () => void;
  entry?: BlockEntry;
}) {
  const { api } = useSession();
  const closed = ['done', 'incomplete', 'cancelled'].includes(ticket.status);
  const load = useCallback(
    () =>
      mayPlan && !closed ? getMaintenanceCatalog(api).catch(() => null) : Promise.resolve(null),
    [api, mayPlan, closed],
  );
  const catalog = useAsync(load, [api, mayPlan, closed]).data ?? null;
  const save = useAction();
  const [tierId, setTierId] = useState<string | null>(ticket.maintenance_tier?.id ?? null);

  const tier = ticket.maintenance_tier ?? null;
  const estimate = hoursToMinutes(tier?.quota_hours);
  const quota = ticket.quota ?? null;
  if (tier === null && !mayPlan) return null;

  return (
    <>
      <Heading
        title="לפי מחירון האחזקה"
        description="הזמן המשוער הוא הערכה לתכנון בלבד. על חשבון שעות המסלול נרשם הזמן בפועל."
      />
      <Card>
        <Row
          label="עבודה מהמחירון"
          value={tier === null ? 'לא נבחר' : (tier.name ?? tier.code ?? '')}
        />
        <Row
          label="זמן משוער לפי המחירון"
          value={estimate === null ? 'לא נקבע' : formatMinutes(estimate)}
        />
        <Row
          label="זמן בפועל"
          value={
            ticket.status === 'open' || ticket.status === 'assigned_to_visit'
              ? 'הטיפול טרם התחיל'
              : ticket.actual_minutes == null
                ? 'טרם הסתיימה'
                : formatMinutes(ticket.actual_minutes)
          }
        />
        {ticket.tier_gap_flagged === true ? (
          <Badge
            label={`פער של ${String(Math.abs(ticket.tier_gap_percent ?? 0))}% מההערכה — מסומן להנהלה`}
          />
        ) : null}
        {quota === null ? null : (
          <Row
            label="מול שעות המסלול"
            value={
              quota.fits
                ? `נכנסת בשעות שנשארו במסלול${quota.remaining_minutes === null ? '' : ` (יתרה ${formatMinutes(quota.remaining_minutes)})`}`
                : quota.approved_overage
                  ? 'מעבר לשעות המסלול — אושר זמן נוסף'
                  : `לא נכנסת בשעות שנשארו במסלול (יתרה ${formatMinutes(Math.max(0, quota.remaining_minutes ?? 0))}) — נדרש אישור לזמן נוסף לפני תחילת העבודה`
            }
          />
        )}
      </Card>
      {catalog === null ? null : (
        <MaybeRow
          entry={entry}
          title="בחירת עבודה מהמחירון"
          explanation="מסווג את העבודה; אינו אישור לקוח"
        >
          <FormCard
            title="בחירת עבודה מהמחירון"
            description="מסווג את העבודה; אינו אישור לקוח"
            action={save}
            submitLabel="שמירת הבחירה מהמחירון"
            disabled={tierId === (tier?.id ?? null)}
            onSubmit={() => {
              save.run(async () => {
                await setTicketTier(api, ticket.id, { maintenance_tier_id: tierId });
                reload();
              }, 'הבחירה נשמרה.');
            }}
          >
            <Picker
              label="עבודה מהמחירון"
              options={catalog.tiers
                .filter((row) => row.is_active)
                .map((row) => ({
                  value: row.id,
                  label: `${row.name} · בערך ${formatMinutes(hoursToMinutes(row.quota_hours) ?? TIER_QUOTA_FALLBACK_MINUTES)}`,
                }))}
              value={tierId}
              onChange={setTierId}
              emptyLabel="לא נבחר"
            />
          </FormCard>
        </MaybeRow>
      )}
    </>
  );
}

/** The form as it always was ('open'), or behind its ActionRow ('row'). */
function MaybeRow({
  entry,
  title,
  explanation,
  children,
}: {
  entry: BlockEntry;
  title: string;
  explanation: string;
  children: ReactNode;
}) {
  if (entry === 'open') return <>{children}</>;
  return (
    <RowEntry title={title} explanation={explanation}>
      {children}
    </RowEntry>
  );
}

// ---------------------------------------------------------------------------
// Surcharges on a piece of work (§40).
// ---------------------------------------------------------------------------

export function SurchargesBlock({
  kind,
  sourceId,
  isOwnWork,
  entry = 'open',
}: {
  kind: 'ticket' | 'visit' | 'sos';
  sourceId: string;
  isOwnWork: boolean;
  entry?: BlockEntry;
}) {
  const { api, actor } = useSession();
  const role = actor?.actor_type === 'employee' ? actor.role : null;
  const customerOwner =
    actor?.actor_type === 'customer_user' && actor.role === 'primary_account_owner';
  const createScope =
    role === null ? 'none' : employeePermissionScope(role, 'time_overages', 'create');
  const mayRequest = createScope === 'all' || (createScope === 'own' && isOwnWork);
  const mayRecord =
    role !== null && employeePermissionScope(role, 'time_overages', 'approve_manual') === 'all';
  const mayRead =
    customerOwner ||
    (role !== null && employeePermissionScope(role, 'time_overages', 'read') !== 'none');

  const load = useCallback(async () => {
    if (!mayRead) return null;
    const filter =
      kind === 'ticket'
        ? { ticket_id: sourceId }
        : kind === 'visit'
          ? { visit_id: sourceId }
          : { sos_request_id: sourceId };
    const [page, catalog] = await Promise.all([
      listSurcharges(api, { ...filter, limit: 50 }),
      mayRequest ? getMaintenanceCatalog(api).catch(() => null) : Promise.resolve(null),
    ]);
    return {
      items: page.items,
      surcharges: (catalog?.surcharges ?? []).filter((line) => line.is_active),
    };
  }, [api, kind, sourceId, mayRead, mayRequest]);
  const state = useAsync(load, [api, kind, sourceId, mayRead, mayRequest]);

  const request = useAction();
  const [surchargeId, setSurchargeId] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const data = state.data ?? null;
  if (data === null) return null;
  const pending = data.items.filter((item) => item.status === 'pending_approval');

  return (
    <>
      <Heading
        title="עבודות בתשלום נוסף"
        description="תוספת מחויבת בנפרד, מע״מ מעליה, ורק אחרי שאישור הלקוח נרשם: מי, מתי ובאיזה אמצעי."
      />
      {data.items.map((item) =>
        entry === 'row' && item.status === 'pending_approval' ? (
          /* A pending request is state the screen must show without a tap
             (round 2b item 10): one highlighted line, not a form. */
          <View key={item.id} style={styles.pendingRow}>
            <Text style={styles.pendingText}>
              {`עבודה בתשלום נוסף: ${item.name} · ${formatMoney(item.amount)} · ממתין לאישור הלקוח`}
            </Text>
          </View>
        ) : (
          <Card key={item.id}>
            <Row label="תוספת" value={item.name} />
            <Row label="סכום לפני מע״מ" value={formatMoney(item.amount)} />
            <Row label="מצב" value={labelFor(SURCHARGE_STATUS_LABELS, item.status)} />
            {item.decided_at === null ? null : (
              <Row
                label="ההחלטה"
                value={`${orDash(item.decided_by_name)} · ${labelFor(SURCHARGE_CHANNEL_LABELS, item.approval_channel ?? '')} · ${formatInstant(item.decided_at)}`}
              />
            )}
          </Card>
        ),
      )}
      {mayRequest && data.surcharges.length > 0 ? (
        <MaybeRow
          entry={entry}
          title="הצעת עבודה נוספת"
          explanation="מהמחירון · הלקוח מאשר לפני · מע״מ בנפרד"
        >
          <FormCard
            title="הצעת עבודה נוספת"
            description="מהמחירון · הלקוח מאשר לפני · מע״מ בנפרד."
            action={request}
            submitLabel="שליחה לאישור הלקוח"
            disabled={surchargeId === null}
            onSubmit={() => {
              if (surchargeId === null) return;
              request.run(async () => {
                await requestSurcharge(api, {
                  surcharge_id: surchargeId,
                  ticket_id: kind === 'ticket' ? sourceId : null,
                  visit_id: kind === 'visit' ? sourceId : null,
                  sos_request_id: kind === 'sos' ? sourceId : null,
                  note: optional(note),
                });
                state.reload();
              }, 'התוספת נשלחה לאישור.');
            }}
          >
            <Picker
              label="התוספת"
              options={data.surcharges.map((line) => ({
                value: line.id,
                label: `${line.name} · ${formatMoney(line.amount)}`,
              }))}
              value={surchargeId}
              onChange={setSurchargeId}
            />
            <Field label="הערה" value={note} onChangeText={setNote} multiline />
          </FormCard>
        </MaybeRow>
      ) : null}
      {pending.map((item) =>
        mayRecord ? (
          <RecordDecision key={item.id} item={item} onDone={state.reload} />
        ) : customerOwner ? (
          <CustomerDecision key={item.id} item={item} onDone={state.reload} />
        ) : mayRequest ? (
          <CancelSurcharge key={item.id} item={item} onDone={state.reload} />
        ) : null,
      )}
    </>
  );
}

function RecordDecision({ item, onDone }: { item: SurchargeApplication; onDone: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [decision, setDecision] = useState<'approved' | 'declined'>('approved');
  const [channel, setChannel] = useState<'phone' | 'whatsapp' | 'email' | 'in_person'>('phone');
  const [approver, setApprover] = useState('');
  return (
    <FormCard
      title={`רישום החלטת הלקוח · ${item.name}`}
      description="לאישור שהתקבל בטלפון, בוואטסאפ, בדוא״ל או פנים אל פנים. שם המאשר נשמר."
      action={action}
      submitLabel="רישום ההחלטה"
      disabled={approver.trim() === ''}
      onSubmit={() => {
        action.run(async () => {
          await recordSurchargeDecision(api, item.id, {
            decision,
            channel,
            approver_name: approver.trim(),
          });
          onDone();
        }, 'ההחלטה נרשמה.');
      }}
    >
      <FilterRow>
        <Chip
          label="אושרה"
          active={decision === 'approved'}
          onPress={() => setDecision('approved')}
        />
        <Chip
          label="נדחתה"
          active={decision === 'declined'}
          onPress={() => setDecision('declined')}
        />
      </FilterRow>
      <FilterRow>
        {(['phone', 'whatsapp', 'email', 'in_person'] as const).map((value) => (
          <Chip
            key={value}
            label={labelFor(SURCHARGE_CHANNEL_LABELS, value)}
            active={channel === value}
            onPress={() => setChannel(value)}
          />
        ))}
      </FilterRow>
      <Field label="מי החליט (שם)" value={approver} onChangeText={setApprover} />
    </FormCard>
  );
}

function CustomerDecision({ item, onDone }: { item: SurchargeApplication; onDone: () => void }) {
  const { api } = useSession();
  const approve = useAction();
  const decline = useAction();
  return (
    <>
      <FormCard
        title={`${item.name} · ${formatMoney(item.amount)} לפני מע״מ`}
        description="התוספת תחויב בנפרד, מע״מ מעליה, רק אם תאשרו. העבודה תתבצע לאחר האישור."
        action={approve}
        submitLabel="מאשר/ת"
        onSubmit={() => {
          approve.run(async () => {
            await decideSurchargeAsCustomer(api, item.id, { decision: 'approved' });
            onDone();
          }, 'האישור נשלח.');
        }}
      />
      <FormCard
        title="לא לאשר"
        action={decline}
        submitLabel="לא מאשר/ת"
        tone="secondary"
        onSubmit={() => {
          decline.run(async () => {
            await decideSurchargeAsCustomer(api, item.id, { decision: 'declined' });
            onDone();
          }, 'ההחלטה נשלחה.');
        }}
      />
    </>
  );
}

function CancelSurcharge({ item, onDone }: { item: SurchargeApplication; onDone: () => void }) {
  const { api } = useSession();
  const action = useAction();
  return (
    <FormCard
      title={`ביטול ההצעה · ${item.name}`}
      action={action}
      submitLabel="ביטול"
      tone="secondary"
      onSubmit={() => {
        action.run(async () => {
          await cancelSurcharge(api, item.id);
          onDone();
        }, 'ההצעה בוטלה.');
      }}
    />
  );
}

const styles = StyleSheet.create({
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  dayRow: { gap: 6 },
  // The one highlighted line a pending approval request is (round 2b item 10).
  pendingRow: {
    minHeight: 52,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: palette.gold,
    backgroundColor: palette.tint,
  },
  pendingText: {
    fontSize: T.label,
    fontFamily: nativeFonts.heading.bold,
    color: palette.warnText,
    textAlign: 'right',
  },
});
