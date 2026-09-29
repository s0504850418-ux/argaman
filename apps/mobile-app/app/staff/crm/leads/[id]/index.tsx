import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text } from 'react-native';

import {
  addLeadNote,
  assignLead,
  changeLeadStage,
  createQuote,
  deleteLead,
  getLead,
  listEmployees,
  logLeadCall,
  scheduleLeadFollowUp,
  updateLead,
} from '@argaman/api-client';
import type { EmployeeSummary, LeadActivity, LeadDetail } from '@argaman/api-client';
import { nextStagesFrom } from '@argaman/business-rules';
import { leadWizardParams } from '@argaman/client-core';
import {
  Badge,
  Button,
  Card,
  Chip,
  ConfirmDialog,
  DateField,
  ErrorPanel,
  Field,
  Note,
  NumberField,
  Row,
  TimeField,
  formatInstant,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  LEAD_ACTIVITY_LABELS,
  LEAD_CALL_OUTCOMES,
  LEAD_CALL_OUTCOME_LABELS,
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { LeadCallOutcome, LeadSource, LeadStage } from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FilterRow, FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { QUOTE_OUTCOME_LABELS, pricingLabel } from '@/lib/quote-labels';
import { optional, useAction } from '@/lib/staff';
import type { ActionState } from '@/lib/staff';

import {
  emailHref,
  followUpLabel,
  followUpPresets,
  telephoneHref,
  typedFollowUpInstant,
  whatsAppHref,
} from '@/lib/crm-helpers';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One lead, and everything anybody does to it — the web's `/crm/leads/[id]`
 * on the owner's phone (DECISIONS.md section 18).
 *
 * Built around the web's measurement: how many taps the common acts cost.
 * Moving a stage is one — a row of chips, one per stage the lead may move to,
 * so nothing is selected and then confirmed. Setting a follow-up is one for
 * the three dates it usually is, and a typed box for the times it is not.
 * Ringing and messaging are one, handed to the operating system. The stages
 * offered come from the shared rule (section 4: forward only; `won` and
 * `lost` from anywhere), and the server judges the move again.
 *
 * The order down the screen is the order of the work: who they are and how
 * to reach them, what to do next, what was said, what was quoted, what
 * happened. A lead that has been won ends with the one act that is not
 * reversible, kept on its own screen (section 5) so nobody performs it by
 * reflex.
 */

/** The line the web shows after every act on this page. */
const DONE = 'הפעולה נרשמה.';

interface LeadPage {
  lead: LeadDetail;
  employees: EmployeeSummary[];
}

export default function StaffLeadScreen() {
  return (
    <OwnerOnly>
      <LeadLoader />
    </OwnerOnly>
  );
}

function LeadLoader() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();

  const load = useCallback(async (): Promise<LeadPage> => {
    const [lead, employees] = await Promise.all([
      getLead(api, id),
      // The picker is the poorer for a refused staff list; the lead is not.
      listEmployees(api).catch(() => [] as EmployeeSummary[]),
    ]);
    return { lead, employees };
  }, [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הליד לא נמצא.">
      {(page) => <LeadBody page={page} reload={state.reload} />}
    </Loaded>
  );
}

function LeadBody({ page, reload }: { page: LeadPage; reload: () => void }) {
  const router = useRouter();
  const { lead, employees } = page;
  const closed = lead.stage === 'won' || lead.stage === 'lost';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{lead.business_name}</Text>
      <FilterRow>
        <Badge label={LEAD_STAGE_LABELS[lead.stage]} />
        <Badge label={followUpLabel(lead)} />
      </FilterRow>

      <ContactCard lead={lead} />
      <CallLogCard lead={lead} reload={reload} />

      {lead.converted_at === null ? null : (
        <>
          <Heading title="הליד הזה כבר לקוח" />
          <Card>
            <Text style={styles.body}>
              הומר ללקוח ב־{formatInstant(lead.converted_at)}. ההיסטוריה נשמרת כאן, והעבודה התפעולית
              מתנהלת מכרטיס הסניף.
            </Text>
            <Button
              label="כרטיס הסניף"
              tone="secondary"
              onPress={() => router.push(`/staff/customers/${lead.converted_site_id ?? ''}`)}
            />
          </Card>
        </>
      )}

      {closed ? null : <NextStep lead={lead} employees={employees} reload={reload} />}
      {closed ? null : <LoseCard lead={lead} reload={reload} />}

      <NoteCard lead={lead} reload={reload} />

      <QuotesSection lead={lead} closed={closed} reload={reload} />

      {lead.stage === 'won' && lead.converted_at === null ? (
        <>
          <Heading
            title="המרה ללקוח"
            description="זכייה בליד אינה יוצרת לקוח. ההמרה נעשית באשף הקמת הלקוח, שנפתח עם פרטי הליד; בסיום ההקמה נוצר הסניף עם מסלול, והליד מסומן כהומר."
          />
          <Button
            label="פתיחת מסך ההמרה"
            onPress={() =>
              router.push({ pathname: '/staff/customers/new', params: leadWizardParams(lead) })
            }
          />
        </>
      ) : null}

      <Heading title="פרטי הליד" />
      <EditCard lead={lead} reload={reload} />

      <Heading title="היסטוריה" />
      <History activities={lead.activities} />

      {lead.converted_at === null ? <DeleteSection lead={lead} /> : null}

      <Button
        label="חזרה ללידים"
        tone="secondary"
        onPress={() => router.push('/staff/crm/leads')}
      />
    </ScrollView>
  );
}

/** What a row of one-tap chips has to say afterwards: the refusal, or the line the web shows. */
function Outcome({ action }: { action: ActionState }) {
  return (
    <>
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
    </>
  );
}

/** Who they are and how to reach them. A link with nothing behind it is not shown. */
function ContactCard({ lead }: { lead: LeadDetail }) {
  // A `tel:`, `wa.me` or `mailto:` link, handed to whatever the phone has for
  // it. The web's `ContactAction` is a plain anchor for the same reason. A
  // device with nothing to open it says so inline (round 2b item 5: the app's
  // own notice, never the system's Alert) rather than doing nothing.
  const [linkError, setLinkError] = useState<string | null>(null);
  const openLink = (href: string) => {
    Linking.openURL(href).catch(() => {
      setLinkError('לא ניתן לפתוח את הקישור במכשיר זה.');
    });
  };

  const links = [
    { label: 'חיוג', href: telephoneHref(lead.phone) },
    { label: 'וואטסאפ', href: whatsAppHref(lead.phone) },
    { label: 'דוא״ל', href: emailHref(lead.email) },
  ].filter((link): link is { label: string; href: string } => link.href !== null);

  return (
    <Card>
      {links.length === 0 ? null : (
        <FilterRow>
          {links.map((link) => (
            <Chip
              key={link.label}
              label={link.label}
              active={false}
              role="button"
              onPress={() => openLink(link.href)}
            />
          ))}
        </FilterRow>
      )}
      {linkError === null ? null : <Note>{linkError}</Note>}
      <Row label="איש קשר" value={lead.contact_name ?? '—'} />
      <Row label="טלפון" value={<PhoneLink phone={lead.phone} />} />
      <Row label="דוא״ל" value={lead.email ?? '—'} />
      <Row label="כתובת" value={lead.address ?? '—'} />
      <Row label="אזור" value={lead.service_area ?? '—'} />
      <Row label="מקור" value={LEAD_SOURCE_LABELS[lead.source]} />
      <Row label="אחראי" value={lead.assigned_employee_name ?? 'ללא אחראי'} />
      <Row label="נפתח" value={formatInstant(lead.created_at)} />
      {lead.lost_reason === null ? null : <Row label="סיבת סגירה" value={lead.lost_reason} />}
      {lead.notes === null ? null : <Text style={styles.body}>{lead.notes}</Text>}
    </Card>
  );
}

/**
 * The stage moves, the follow-up and the owner: the acts that cost one tap on
 * the web, in one card. Each group reports its own outcome underneath it.
 */
function NextStep({
  lead,
  employees,
  reload,
}: {
  lead: LeadDetail;
  employees: EmployeeSummary[];
  reload: () => void;
}) {
  const { api } = useSession();
  const move = useAction();
  const follow = useAction();
  const assign = useAction();

  // The "other time" is picked, never typed (owner instruction, round 2a item 5,
  // 2026-09-29): a day from the calendar and an hour from the clock, joined
  // back into the `YYYY-MM-DD HH:MM` that `typedFollowUpInstant` reads.
  const [typedDate, setTypedDate] = useState('');
  const [typedTime, setTypedTime] = useState('');
  const [typedInvalid, setTypedInvalid] = useState(false);
  const [assignee, setAssignee] = useState<string | null>(lead.assigned_employee_id);

  // `lost` has a form of its own below, because it requires a reason.
  const nextStages = nextStagesFrom(lead.stage).filter((stage) => stage !== 'lost');
  // The device's clock read through the business timezone, as the web reads the server's.
  const presets = followUpPresets(new Date());

  const moveTo = (stage: LeadStage) => {
    move.run(async () => {
      await changeLeadStage(api, lead.id, { stage });
      reload();
    }, DONE);
  };

  /** `at: null` completes the follow-up; any other value schedules or moves it. */
  const scheduleAt = (at: string | null) => {
    follow.run(async () => {
      await scheduleLeadFollowUp(api, lead.id, { at });
      reload();
    }, DONE);
  };

  const scheduleTyped = () => {
    const at = typedFollowUpInstant(`${typedDate} ${typedTime}`);
    /*
     * An empty or half-typed box is somebody changing their mind, not a
     * completed follow-up. `at: null` is how the API is told a follow-up was
     * done, and "המעקב בוצע" has its own chip beside it; this one refuses, as
     * the web's `followUpInstantFrom` does, with the web's own words.
     */
    if (at === null) {
      setTypedInvalid(true);
      return;
    }
    setTypedInvalid(false);
    scheduleAt(at);
  };

  const submitAssign = () => {
    assign.run(async () => {
      await assignLead(api, lead.id, { assigned_employee_id: assignee });
      reload();
    }, DONE);
  };

  return (
    <>
      <Heading
        title="הצעד הבא"
        description="כל פעולה כאן היא לחיצה אחת. מה שדורש הקלדה — הערה, סיבת סגירה, מועד לא שגרתי — יש לו שדה משלו."
      />
      <Card>
        <Text style={styles.label}>קידום בצנרת</Text>
        {/* `won` is highlighted, as the web gives it the primary tone. */}
        <FilterRow>
          {nextStages.map((stage) => (
            <Chip
              key={stage}
              label={LEAD_STAGE_LABELS[stage]}
              active={stage === 'won'}
              role="button"
              disabled={move.busy}
              onPress={() => moveTo(stage)}
            />
          ))}
        </FilterRow>
        <Outcome action={move} />

        <Text style={styles.label}>מעקב</Text>
        <FilterRow>
          {presets.map((preset) => (
            <Chip
              key={preset.key}
              label={preset.label}
              active={false}
              role="button"
              disabled={follow.busy}
              onPress={() => scheduleAt(preset.at)}
            />
          ))}
          {lead.next_follow_up_at === null ? null : (
            <Chip
              label="המעקב בוצע"
              active={false}
              role="button"
              disabled={follow.busy}
              onPress={() => scheduleAt(null)}
            />
          )}
        </FilterRow>
        <DateField
          label="מועד אחר — תאריך"
          value={typedDate}
          onChange={setTypedDate}
          editable={!follow.busy}
        />
        <TimeField
          label="מועד אחר — שעה (שעון ישראל)"
          value={typedTime}
          onChange={setTypedTime}
          editable={!follow.busy}
        />
        {typedInvalid ? <Note>אחד השדות אינו תקין.</Note> : null}
        <Button
          label="קביעת מעקב"
          tone="secondary"
          onPress={scheduleTyped}
          disabled={follow.busy}
        />
        <Outcome action={follow} />

        <Text style={styles.label}>שיוך אחראי</Text>
        <Picker
          label="אחראי"
          emptyLabel="ללא אחראי"
          options={employees.map((employee) => ({
            value: employee.id,
            label: employee.full_name,
          }))}
          value={assignee}
          onChange={setAssignee}
          disabled={assign.busy}
        />
        <Button label="שיוך" tone="secondary" onPress={submitAssign} disabled={assign.busy} />
        <Outcome action={assign} />
      </Card>
    </>
  );
}

/** Closing without a deal. The reason is required, and the server holds it to that. */
function LoseCard({ lead, reload }: { lead: LeadDetail; reload: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [reason, setReason] = useState('');

  const submit = () => {
    action.run(async () => {
      await changeLeadStage(api, lead.id, { stage: 'lost', lost_reason: reason.trim() });
      reload();
    }, DONE);
  };

  return (
    <>
      <Heading title="סגירה ללא עסקה" />
      <FormCard
        title="הליד לא נסגר"
        description="חובה לציין סיבה. צנרת מלאה בלידים שהתקררו בלי שאיש רשם למה היא הדבר היחיד ש-CRM לא יכול להרשות לעצמו."
        action={action}
        submitLabel="סגירה ללא עסקה"
        onSubmit={submit}
        disabled={reason.trim() === ''}
        tone="danger"
      >
        <Field label="הסיבה" value={reason} onChangeText={setReason} editable={!action.busy} />
      </FormCard>
    </>
  );
}

/**
 * "תיעוד שיחה" (owner instruction 8, 2026-09-24): after ringing from the
 * phone, one tap says how it went; the note is optional and the time is the
 * server's. Nothing is dialled or recorded by the app.
 */
function CallLogCard({ lead, reload }: { lead: LeadDetail; reload: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [note, setNote] = useState('');

  const log = (outcome: LeadCallOutcome) => {
    action.run(async () => {
      await logLeadCall(api, lead.id, { outcome, note: optional(note) });
      setNote('');
      reload();
    }, `נרשם: ${LEAD_CALL_OUTCOME_LABELS[outcome]}.`);
  };

  return (
    <Card>
      <Text style={styles.title}>תיעוד שיחה</Text>
      <Field
        label="הערה (לא חובה)"
        value={note}
        onChangeText={setNote}
        multiline
        editable={!action.busy}
      />
      <FilterRow>
        {LEAD_CALL_OUTCOMES.map((outcome) => (
          <Chip
            key={outcome}
            label={LEAD_CALL_OUTCOME_LABELS[outcome]}
            active={false}
            role="button"
            disabled={action.busy}
            onPress={() => log(outcome)}
          />
        ))}
      </FilterRow>
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
      {action.done === null ? null : <Text style={styles.hint}>{action.done}</Text>}
    </Card>
  );
}

/** Two lines about what was said, straight into the timeline. */
function NoteCard({ lead, reload }: { lead: LeadDetail; reload: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [body, setBody] = useState('');

  const submit = () => {
    action.run(async () => {
      await addLeadNote(api, lead.id, { body: body.trim() });
      setBody('');
      reload();
    }, DONE);
  };

  return (
    <FormCard
      title="הערה מהירה"
      action={action}
      submitLabel="שמירת הערה"
      onSubmit={submit}
      disabled={body.trim() === ''}
    >
      <Field
        label="מה נאמר"
        value={body}
        onChangeText={setBody}
        multiline
        editable={!action.busy}
      />
    </FormCard>
  );
}

/**
 * The quotes on this lead (section 6): the same quote rules as a site's, and
 * billable only once the lead has a site, which happens at conversion.
 */
function QuotesSection({
  lead,
  closed,
  reload,
}: {
  lead: LeadDetail;
  closed: boolean;
  reload: () => void;
}) {
  const router = useRouter();

  return (
    <>
      <Heading
        title="הצעות מחיר"
        description="העסקה נסגרת בטלפון או בוואטסאפ ונרשמת במערכת. הצעה לליד תהיה ניתנת לחיוב רק אחרי ההמרה ללקוח."
      />
      {lead.quotes.length === 0 ? (
        <Text style={styles.hint}>לא נפתחו הצעות מחיר לליד הזה.</Text>
      ) : (
        lead.quotes.map((quote) => (
          <Card key={quote.id} onPress={() => router.push(`/staff/quotes/${quote.id}`)}>
            <Text style={styles.title}>{quote.description}</Text>
            <Row label="תמחור" value={pricingLabel(quote)} />
            <Row label="סכום" value={formatMoney(quote.agreed_price)} />
            <Row label="תוצאה" value={labelFor(QUOTE_OUTCOME_LABELS, quote.outcome)} />
            <Row label="חיוב" value={quote.site_id === null ? 'לאחר המרה ללקוח' : 'ניתן לחיוב'} />
          </Card>
        ))
      )}
      {lead.converted_at === null && !closed ? (
        <CreateQuoteCard lead={lead} reload={reload} />
      ) : null}
    </>
  );
}

function CreateQuoteCard({ lead, reload }: { lead: LeadDetail; reload: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [description, setDescription] = useState('');
  const [agreedPrice, setAgreedPrice] = useState('');
  const [isStandard, setIsStandard] = useState(true);

  const submit = () => {
    action.run(async () => {
      await createQuote(api, {
        lead_id: lead.id,
        // A lead's quote is what the customer asked for, as the web opens it.
        source: 'customer_requested',
        description: description.trim(),
        is_standard: isStandard,
        // A decimal string submitted as typed; nothing here parses it.
        agreed_price: agreedPrice.trim() === '' ? null : normaliseAmount(agreedPrice),
      });
      reload();
    }, DONE);
  };

  return (
    <FormCard
      title="פתיחת הצעת מחיר"
      action={action}
      submitLabel="פתיחת הצעה"
      onSubmit={submit}
      disabled={description.trim() === ''}
    >
      <Field
        label="תיאור העבודה"
        value={description}
        onChangeText={setDescription}
        multiline
        editable={!action.busy}
      />
      <NumberField
        label="הסכום (מספר עשרוני בשקלים, למשל 1450.00. אפשר להשאיר ריק.)"
        kind="decimal"
        value={agreedPrice}
        onChangeText={setAgreedPrice}
        editable={!action.busy}
      />
      <FilterRow>
        <Chip
          label="מחיר לפי מחירון"
          active={isStandard}
          disabled={action.busy}
          onPress={() => setIsStandard(true)}
        />
        <Chip
          label="מחיר מיוחד"
          active={!isStandard}
          disabled={action.busy}
          onPress={() => setIsStandard(false)}
        />
      </FilterRow>
    </FormCard>
  );
}

/** The editable details, all of them, saved together against the version the screen was read from. */
function EditCard({ lead, reload }: { lead: LeadDetail; reload: () => void }) {
  const { api } = useSession();
  const action = useAction();

  const [businessName, setBusinessName] = useState(lead.business_name);
  const [contactName, setContactName] = useState(lead.contact_name ?? '');
  const [phone, setPhone] = useState(lead.phone ?? '');
  const [email, setEmail] = useState(lead.email ?? '');
  const [address, setAddress] = useState(lead.address ?? '');
  const [serviceArea, setServiceArea] = useState(lead.service_area ?? '');
  const [source, setSource] = useState<LeadSource>(lead.source);
  const [notes, setNotes] = useState(lead.notes ?? '');

  const submit = () => {
    action.run(async () => {
      await updateLead(api, lead.id, {
        business_name: businessName.trim(),
        contact_name: optional(contactName),
        phone: optional(phone),
        email: optional(email),
        address: optional(address),
        service_area: optional(serviceArea),
        source,
        notes: optional(notes),
        // The version the screen was rendered from: a lead that changed while
        // it was open is refused rather than overwritten.
        expected_version: lead.version,
      });
      reload();
    }, DONE);
  };

  return (
    <FormCard
      title="עריכה"
      description="הטופס שומר את כל השדות יחד. שדה שנמחק — נמחק."
      action={action}
      submitLabel="שמירת הפרטים"
      onSubmit={submit}
      disabled={businessName.trim() === ''}
    >
      <Field
        label="שם העסק"
        value={businessName}
        onChangeText={setBusinessName}
        editable={!action.busy}
      />
      <Field
        label="איש קשר"
        value={contactName}
        onChangeText={setContactName}
        editable={!action.busy}
      />
      <Field label="טלפון" value={phone} onChangeText={setPhone} editable={!action.busy} />
      <Field
        label="דוא״ל"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        editable={!action.busy}
      />
      <Field label="כתובת" value={address} onChangeText={setAddress} editable={!action.busy} />
      <ServiceAreaPicker
        label="אזור"
        value={serviceArea}
        onChange={setServiceArea}
        disabled={action.busy}
      />
      <Text style={styles.label}>מקור</Text>
      <FilterRow>
        {LEAD_SOURCES.map((value) => (
          <Chip
            key={value}
            label={LEAD_SOURCE_LABELS[value]}
            active={source === value}
            disabled={action.busy}
            onPress={() => setSource(value)}
          />
        ))}
      </FilterRow>
      <Field
        label="הערות"
        value={notes}
        onChangeText={setNotes}
        multiline
        editable={!action.busy}
      />
    </FormCard>
  );
}

/** The activity timeline, as the API orders it, in the web's words. */
function History({ activities }: { activities: LeadActivity[] }) {
  if (activities.length === 0) return <Text style={styles.hint}>אין עדיין היסטוריה.</Text>;

  return (
    <>
      {activities.map((activity) => {
        const detail = describeChange(activity.previous_value, activity.new_value);
        return (
          <Card key={activity.id}>
            <Text style={styles.title}>
              {activity.activity_type === 'call_logged'
                ? `שיחה · ${callOutcomeLabel(activity.new_value)}`
                : LEAD_ACTIVITY_LABELS[activity.activity_type]}
            </Text>
            <Text style={styles.hint}>
              {formatInstant(activity.occurred_at)}
              {activity.actor_name === null ? '' : ` · ${activity.actor_name}`}
            </Text>
            {detail === null ? null : <Text style={styles.hint}>{detail}</Text>}
            {activity.body === null ? null : <Text style={styles.body}>{activity.body}</Text>}
          </Card>
        );
      })}
    </>
  );
}

/**
 * What moved, in words. Copied from the web's lead page
 * (`apps/admin-web/src/app/(app)/crm/leads/[id]/page.tsx`).
 *
 * The timeline stores which fields changed rather than a copy of the record,
 * so this names them instead of printing JSON at somebody who is about to
 * telephone a customer. A change with nothing readable in it shows the act
 * alone, which is still the useful half.
 */
function describeChange(previous: unknown, next: unknown): string | null {
  if (typeof next !== 'object' || next === null) return null;

  const fields = Object.keys(next);
  if (fields.length === 0) return null;

  const stage = (next as { stage?: unknown }).stage;
  if (typeof stage === 'string') {
    const from = (previous as { stage?: unknown } | null)?.stage;
    const fromLabel =
      typeof from === 'string' ? (LEAD_STAGE_LABELS[from as LeadStage] ?? from) : null;
    const toLabel = LEAD_STAGE_LABELS[stage as LeadStage] ?? stage;
    return fromLabel === null ? toLabel : `${fromLabel} ← ${toLabel}`;
  }

  return fields.map((field) => FIELD_LABELS[field] ?? field).join(', ');
}

/**
 * Deleting the lead. The web offers this to `owner_admin` alone; every
 * screen here is the owner's, so the only condition left is the web's other
 * one — a converted lead stays.
 *
 * A lead holds no money and no history anyone else relies on, so it is the one record that may be deleted (owner's answer, round 2a, 2026-09-29): "no deletion anywhere" covers employees, customers and branches, which are disabled or archived instead.
 * The question is asked in the app's own dialog, not a system alert (round 2a).
 */
function DeleteSection({ lead }: { lead: LeadDetail }) {
  const { api } = useSession();
  const router = useRouter();
  const remove = useAction();
  const [confirming, setConfirming] = useState(false);

  return (
    <>
      <Heading
        title="מחיקה"
        description="מסירה את הליד ואת ההיסטוריה שלו מהמסכים. ליד שכבר הומר ללקוח אינו ניתן למחיקה — מחיקתו הייתה משאירה סניף שאיש אינו יודע מאיפה הגיע."
      />
      <Button
        label="מחיקת הליד"
        tone="danger"
        onPress={() => {
          setConfirming(true);
        }}
        disabled={remove.busy}
      />
      <Outcome action={remove} />
      <ConfirmDialog
        visible={confirming}
        title="מחיקת הליד"
        message="למחוק את הליד ואת ההיסטוריה שלו?"
        confirmLabel="מחיקת הליד"
        tone="danger"
        onConfirm={() => {
          setConfirming(false);
          remove.run(async () => {
            await deleteLead(api, lead.id);
            router.replace('/staff/crm/leads');
          }, 'הליד נמחק.');
        }}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </>
  );
}

/** The web page's own field names for the timeline, copied from the same file. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  business_name: 'שם העסק',
  contact_name: 'איש קשר',
  phone: 'טלפון',
  email: 'דוא״ל',
  address: 'כתובת',
  service_area: 'אזור',
  source: 'מקור',
  notes: 'הערות',
  assigned_employee_id: 'אחראי',
  next_follow_up_at: 'מועד מעקב',
  lost_reason: 'סיבת סגירה',
  customer_id: 'לקוח',
  site_id: 'סניף',
  quote_id: 'הצעת מחיר',
};

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  label: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  done: { fontSize: T.help, textAlign: 'right', color: palette.successText },
});

/** The outcome a call entry carries, in words. */
function callOutcomeLabel(value: unknown): string {
  const outcome =
    typeof value === 'object' && value !== null && 'outcome' in value ? String(value.outcome) : '';
  return (LEAD_CALL_OUTCOME_LABELS as Readonly<Record<string, string>>)[outcome] ?? 'שיחה';
}
