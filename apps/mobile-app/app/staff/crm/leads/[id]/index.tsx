import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';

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
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  Card,
  ClosedSelect,
  CollapsedRow,
  ConfirmDialog,
  DateField,
  ErrorPanel,
  Field,
  ListRow,
  Note,
  NumberField,
  Row,
  SectionTitle,
  TimeField,
  formatInstant,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  LEAD_ACTIVITY_LABELS,
  LEAD_CALL_OUTCOME_LABELS,
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { LeadCallOutcome, LeadSource, LeadStage } from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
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
 * One lead, in the entity template (round 2c): who they are and how to reach
 * them, the call flow that documents a conversation and sets the next step
 * in one guided sequence, and every other act a row opening one sheet.
 *
 * The call flow is the screen's centre: "נענה" opens the documentation and
 * then the next step; "לא נענה" and "ביקש לחזור אליו" ask when to try again.
 * Either way the lead ends the flow with a dated follow-up, so it does not
 * vanish from "דורש טיפול". A lead that has been won ends with the one act
 * that is not reversible, kept on its own screen so nobody performs it by
 * reflex.
 */

/** The line the web shows after every act on this page. */
const DONE = 'הפעולה נרשמה.';

/** The one-tap choices for "מתי", shared by every follow-up question. */
type FollowChoice = 'tomorrow' | 'today' | 'next_week' | 'other';

const FOLLOW_CHOICES: readonly { value: FollowChoice; label: string }[] = [
  { value: 'tomorrow', label: 'מחר בבוקר' },
  { value: 'today', label: 'היום אחר הצהריים' },
  { value: 'next_week', label: 'בעוד שבוע' },
  { value: 'other', label: 'תאריך אחר' },
];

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

/** What a sheet has to say afterwards: the refusal, or the line the web shows. */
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

type Sheet = 'stage' | 'follow' | 'assign' | 'note' | 'quote' | 'edit' | 'lose' | null;

type CallFlow =
  | { outcome: 'answered'; step: 'log' | 'next' }
  | { outcome: 'no_answer' }
  | { outcome: 'call_back' }
  | null;

function LeadBody({ page, reload }: { page: LeadPage; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();
  const { lead, employees } = page;
  const closed = lead.stage === 'won' || lead.stage === 'lost';

  const call = useAction();
  const move = useAction();
  const follow = useAction();
  const assign = useAction();
  const note = useAction();
  const quote = useAction();
  const edit = useAction();
  const lose = useAction();
  const remove = useAction();

  const [sheet, setSheet] = useState<Sheet>(null);
  const [flow, setFlow] = useState<CallFlow>(null);
  const [confirming, setConfirming] = useState(false);

  const openSheet = (which: Exclude<Sheet, null>) => {
    for (const action of [move, follow, assign, note, quote, edit, lose]) action.clear();
    setSheet(which);
  };

  const startFlow = (outcome: LeadCallOutcome) => {
    call.clear();
    follow.clear();
    setFlow(
      outcome === 'answered'
        ? { outcome: 'answered', step: 'log' }
        : outcome === 'no_answer'
          ? { outcome: 'no_answer' }
          : { outcome: 'call_back' },
    );
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{lead.business_name}</Text>
      <View style={styles.badges}>
        <Badge label={LEAD_STAGE_LABELS[lead.stage]} />
        <Badge label={followUpLabel(lead)} />
      </View>

      <ContactCard lead={lead} />

      {/* The call flow (round 2c): one tap on how the call went opens the
          documentation and the next step, in one sheet sequence. */}
      <SectionTitle>תיעוד שיחה</SectionTitle>
      <Text style={styles.hint}>
        לחיצה על תוצאת השיחה פותחת את התיעוד וקובעת מתי חוזרים אל הליד.
      </Text>
      <View style={styles.callRow}>
        <View style={styles.callItem}>
          <Button label="נענה" onPress={() => startFlow('answered')} disabled={call.busy} />
        </View>
        <View style={styles.callItem}>
          <Button
            label="לא נענה"
            tone="secondary"
            onPress={() => startFlow('no_answer')}
            disabled={call.busy}
          />
        </View>
        <View style={styles.callItem}>
          <Button
            label="ביקש לחזור אליו"
            tone="secondary"
            onPress={() => startFlow('call_back')}
            disabled={call.busy}
          />
        </View>
      </View>
      <Outcome action={call} />
      <Outcome action={follow} />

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

      <Heading
        title="הצעות מחיר"
        description="העסקה נסגרת בטלפון או בוואטסאפ ונרשמת במערכת. הצעה לליד תהיה ניתנת לחיוב רק אחרי ההמרה ללקוח."
      />
      {lead.quotes.length === 0 ? (
        <Text style={styles.hint}>לא נפתחו הצעות מחיר לליד הזה.</Text>
      ) : (
        lead.quotes.map((leadQuote) => (
          <ListRow
            key={leadQuote.id}
            title={leadQuote.description}
            badge={labelFor(QUOTE_OUTCOME_LABELS, leadQuote.outcome)}
            line2={`${pricingLabel(leadQuote)} · ${formatMoney(leadQuote.agreed_price)}`}
            line3={leadQuote.site_id === null ? 'חיוב לאחר המרה ללקוח' : 'ניתן לחיוב'}
            onPress={() => router.push(`/staff/quotes/${leadQuote.id}`)}
          />
        ))
      )}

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

      <SectionTitle>עוד פעולות</SectionTitle>
      <Outcome action={move} />
      <Outcome action={assign} />
      <Outcome action={note} />
      <Outcome action={quote} />
      <Outcome action={edit} />
      <Outcome action={lose} />
      <Outcome action={remove} />

      {closed ? null : (
        <ActionRow
          title="קידום בצנרת"
          explanation="מעבר לשלב הבא · קדימה בלבד"
          onPress={() => openSheet('stage')}
        />
      )}
      {closed ? null : (
        <ActionRow
          title="קביעת מעקב"
          explanation="מתי חוזרים אל הליד · נרשם בהיסטוריה"
          onPress={() => openSheet('follow')}
        />
      )}
      <ActionRow
        title="שיוך אחראי"
        explanation="מי מטפל בליד · המערכת אינה משייכת לבד"
        onPress={() => openSheet('assign')}
      />
      <ActionRow
        title="הערה מהירה"
        explanation="שתי שורות על מה שנאמר · ישר להיסטוריה"
        onPress={() => openSheet('note')}
      />
      {lead.converted_at === null && !closed ? (
        <ActionRow
          title="פתיחת הצעת מחיר"
          explanation="נרשמת על הליד · ניתנת לחיוב אחרי המרה"
          onPress={() => openSheet('quote')}
        />
      ) : null}
      <ActionRow
        title="עריכת פרטי הליד"
        explanation="הטופס שומר את כל השדות יחד · שדה שנמחק נמחק"
        onPress={() => openSheet('edit')}
      />
      {closed ? null : (
        <ActionRow
          title="סגירה ללא עסקה"
          explanation="סיבה חובה · הליד יוצא מהצנרת"
          danger
          onPress={() => openSheet('lose')}
        />
      )}
      {lead.converted_at === null ? (
        <ActionRow
          title="מחיקת הליד"
          explanation="מסירה את הליד ואת ההיסטוריה שלו · ליד שהומר אינו נמחק"
          danger
          onPress={() => setConfirming(true)}
        />
      ) : null}

      <Heading title="היסטוריה" />
      <History activities={lead.activities} />

      <Button
        label="חזרה ללידים"
        tone="secondary"
        onPress={() => router.push('/staff/crm/leads')}
      />

      <CallFlowSheets
        lead={lead}
        flow={flow}
        setFlow={setFlow}
        call={call}
        follow={follow}
        reload={reload}
      />
      <StageSheet
        lead={lead}
        visible={sheet === 'stage'}
        action={move}
        onClose={() => setSheet(null)}
        reload={reload}
      />
      <FollowUpSheet
        visible={sheet === 'follow'}
        title="קביעת מעקב"
        explanation="מתי לחזור אל הליד; מעקב שנקבע מחזיק את הליד ברשימת מה שדורש טיפול."
        lead={lead}
        action={follow}
        onClose={() => setSheet(null)}
        reload={reload}
      />
      <AssignSheet
        lead={lead}
        employees={employees}
        visible={sheet === 'assign'}
        action={assign}
        onClose={() => setSheet(null)}
        reload={reload}
      />
      <NoteSheet
        lead={lead}
        visible={sheet === 'note'}
        action={note}
        onClose={() => setSheet(null)}
        reload={reload}
      />
      <QuoteSheet
        lead={lead}
        visible={sheet === 'quote'}
        action={quote}
        onClose={() => setSheet(null)}
        reload={reload}
      />
      <EditSheet
        lead={lead}
        visible={sheet === 'edit'}
        action={edit}
        onClose={() => setSheet(null)}
        reload={reload}
      />
      <LoseSheet
        lead={lead}
        visible={sheet === 'lose'}
        action={lose}
        onClose={() => setSheet(null)}
        reload={reload}
      />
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
    </ScrollView>
  );
}

/** Who they are and how to reach them. A link with nothing behind it is not shown. */
function ContactCard({ lead }: { lead: LeadDetail }) {
  // A `tel:`, `wa.me` or `mailto:` link, handed to whatever the phone has for
  // it. A device with nothing to open it says so inline (round 2b item 5)
  // rather than doing nothing.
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
        <View style={styles.callRow}>
          {links.map((link) => (
            <View key={link.label} style={styles.callItem}>
              <Button
                label={link.label}
                tone="secondary"
                size="sm"
                onPress={() => openLink(link.href)}
              />
            </View>
          ))}
        </View>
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

/** The "מתי" question's fields, shared by the flow sheets and "קביעת מעקב". */
function FollowChoiceFields({
  choice,
  setChoice,
  typedDate,
  setTypedDate,
  typedTime,
  setTypedTime,
  invalid,
  busy,
  extraOptions = [],
}: {
  choice: string;
  setChoice: (next: string) => void;
  typedDate: string;
  setTypedDate: (next: string) => void;
  typedTime: string;
  setTypedTime: (next: string) => void;
  invalid: boolean;
  busy: boolean;
  extraOptions?: { value: string; label: string }[];
}) {
  return (
    <>
      <ClosedSelect
        label="מתי"
        options={[...FOLLOW_CHOICES, ...extraOptions]}
        value={choice}
        onChange={setChoice}
        disabled={busy}
      />
      {choice === 'other' ? (
        <>
          <DateField label="תאריך" value={typedDate} onChange={setTypedDate} editable={!busy} />
          <TimeField
            label="שעה (שעון ישראל)"
            value={typedTime}
            onChange={setTypedTime}
            editable={!busy}
          />
        </>
      ) : null}
      {invalid ? <Note>בחרו תאריך ושעה למועד המותאם.</Note> : null}
    </>
  );
}

/** The follow-up instant a choice means, or null when the typed pair is not ready. */
function followInstant(choice: string, typedDate: string, typedTime: string): string | null {
  if (choice === 'other') return typedFollowUpInstant(`${typedDate} ${typedTime}`);
  const preset = followUpPresets(new Date()).find((candidate) => candidate.key === choice);
  return preset?.at ?? null;
}

/**
 * The call flow: "נענה" documents the call and then asks for the next step;
 * "לא נענה" and "ביקש לחזור אליו" ask when to try again. Every path ends
 * with a dated follow-up.
 */
function CallFlowSheets({
  lead,
  flow,
  setFlow,
  call,
  follow,
  reload,
}: {
  lead: LeadDetail;
  flow: CallFlow;
  setFlow: (next: CallFlow) => void;
  call: ActionState;
  follow: ActionState;
  reload: () => void;
}) {
  const { api } = useSession();
  const [callNote, setCallNote] = useState('');
  const [stageChoice, setStageChoice] = useState('');
  const [choice, setChoice] = useState('tomorrow');
  const [typedDate, setTypedDate] = useState('');
  const [typedTime, setTypedTime] = useState('');
  const [invalid, setInvalid] = useState(false);

  const closeFlow = () => {
    setFlow(null);
    setCallNote('');
    setStageChoice('');
    setChoice('tomorrow');
    setInvalid(false);
  };

  const nextStages = nextStagesFrom(lead.stage).filter((stage) => stage !== 'lost');

  // Step 1 of "נענה": the documentation, saved on its own, then the next
  // question in the same sequence — no reload in between, so nothing closes.
  const submitLog = () => {
    call.run(async () => {
      await logLeadCall(api, lead.id, { outcome: 'answered', note: optional(callNote) });
      setFlow({ outcome: 'answered', step: 'next' });
    }, 'השיחה תועדה.');
  };

  // Step 2 of "נענה": the stage (optional) and the follow-up, together.
  const submitNext = () => {
    const at = followInstant(choice, typedDate, typedTime);
    if (at === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    const stage = nextStages.find((candidate) => candidate === stageChoice);
    follow.run(async () => {
      if (stage !== undefined) await changeLeadStage(api, lead.id, { stage });
      await scheduleLeadFollowUp(api, lead.id, { at });
      closeFlow();
      reload();
    }, DONE);
  };

  // "לא נענה" and "ביקש לחזור אליו": the documentation and the retry time in one act.
  const submitRetry = (outcome: 'no_answer' | 'call_back') => {
    const at = followInstant(choice, typedDate, typedTime);
    if (at === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    call.run(async () => {
      await logLeadCall(api, lead.id, { outcome, note: optional(callNote) });
      await scheduleLeadFollowUp(api, lead.id, { at });
      closeFlow();
      reload();
    }, DONE);
  };

  return (
    <>
      <BottomSheet
        visible={flow?.outcome === 'answered' && flow.step === 'log'}
        title="תיעוד שיחה — נענה"
        explanation="מה דובר ומה סוכם, במילים שלכם; השעה נרשמת מעצמה."
        submitLabel="שמירת התיעוד"
        cancelLabel="חזרה לליד"
        busy={call.busy}
        onSubmit={submitLog}
        onClose={closeFlow}
      >
        <Field
          label="מה דובר ומה סוכם"
          value={callNote}
          onChangeText={setCallNote}
          multiline
          editable={!call.busy}
        />
        {call.error === null ? null : (
          <ErrorPanel message={call.error} reference={call.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={flow?.outcome === 'answered' && flow.step === 'next'}
        title="הצעד הבא"
        explanation="השלב בצנרת אם השתנה, ומתי חוזרים אל הליד."
        submitLabel="שמירת הצעד הבא"
        cancelLabel="חזרה לליד"
        busy={follow.busy}
        onSubmit={submitNext}
        onClose={() => {
          closeFlow();
          reload();
        }}
      >
        <ClosedSelect
          label="שלב"
          options={[
            { value: '', label: 'ללא שינוי שלב' },
            ...nextStages.map((stage) => ({ value: stage, label: LEAD_STAGE_LABELS[stage] })),
          ]}
          value={stageChoice}
          onChange={setStageChoice}
          placeholder="ללא שינוי שלב"
          disabled={follow.busy}
        />
        <FollowChoiceFields
          choice={choice}
          setChoice={setChoice}
          typedDate={typedDate}
          setTypedDate={setTypedDate}
          typedTime={typedTime}
          setTypedTime={setTypedTime}
          invalid={invalid}
          busy={follow.busy}
        />
        {follow.error === null ? null : (
          <ErrorPanel message={follow.error} reference={follow.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={flow?.outcome === 'no_answer'}
        title="לא נענה — מתי לנסות שוב?"
        explanation="השיחה נרשמת בהיסטוריה, והליד מקבל מעקב עם תאריך."
        submitLabel="שמירה"
        cancelLabel="חזרה לליד"
        busy={call.busy}
        onSubmit={() => submitRetry('no_answer')}
        onClose={closeFlow}
      >
        <FollowChoiceFields
          choice={choice}
          setChoice={setChoice}
          typedDate={typedDate}
          setTypedDate={setTypedDate}
          typedTime={typedTime}
          setTypedTime={setTypedTime}
          invalid={invalid}
          busy={call.busy}
        />
        <Field
          label="הערה (לא חובה)"
          value={callNote}
          onChangeText={setCallNote}
          multiline
          editable={!call.busy}
        />
        {call.error === null ? null : (
          <ErrorPanel message={call.error} reference={call.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={flow?.outcome === 'call_back'}
        title="ביקש לחזור אליו — מתי?"
        explanation="השיחה נרשמת בהיסטוריה, והליד מקבל מעקב עם תאריך."
        submitLabel="שמירה"
        cancelLabel="חזרה לליד"
        busy={call.busy}
        onSubmit={() => submitRetry('call_back')}
        onClose={closeFlow}
      >
        <FollowChoiceFields
          choice={choice}
          setChoice={setChoice}
          typedDate={typedDate}
          setTypedDate={setTypedDate}
          typedTime={typedTime}
          setTypedTime={setTypedTime}
          invalid={invalid}
          busy={call.busy}
        />
        <Field
          label="הערה (לא חובה)"
          value={callNote}
          onChangeText={setCallNote}
          multiline
          editable={!call.busy}
        />
        {call.error === null ? null : (
          <ErrorPanel message={call.error} reference={call.reference} />
        )}
      </BottomSheet>
    </>
  );
}

/** Moving the lead forward: the shared rule offers forward stages only. */
function StageSheet({
  lead,
  visible,
  action,
  onClose,
  reload,
}: {
  lead: LeadDetail;
  visible: boolean;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [stageChoice, setStageChoice] = useState('');
  const nextStages = nextStagesFrom(lead.stage).filter((stage) => stage !== 'lost');

  return (
    <BottomSheet
      visible={visible}
      title="קידום בצנרת"
      explanation="קדימה בלבד; סגירה ללא עסקה היא פעולה נפרדת עם סיבה."
      submitLabel="שמירת השלב"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      submitDisabled={stageChoice === ''}
      onSubmit={() => {
        const stage = nextStages.find((candidate) => candidate === stageChoice);
        if (stage === undefined) return;
        action.run(async () => {
          await changeLeadStage(api, lead.id, { stage });
          onClose();
          reload();
        }, DONE);
      }}
      onClose={onClose}
    >
      <ClosedSelect
        label="השלב החדש"
        options={nextStages.map((stage) => ({ value: stage, label: LEAD_STAGE_LABELS[stage] }))}
        value={stageChoice === '' ? null : stageChoice}
        onChange={setStageChoice}
        placeholder="בחירת שלב"
        disabled={action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/** Scheduling (or completing) the follow-up outside a call. */
function FollowUpSheet({
  visible,
  title,
  explanation,
  lead,
  action,
  onClose,
  reload,
}: {
  visible: boolean;
  title: string;
  explanation: string;
  lead: LeadDetail;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [choice, setChoice] = useState('tomorrow');
  const [typedDate, setTypedDate] = useState('');
  const [typedTime, setTypedTime] = useState('');
  const [invalid, setInvalid] = useState(false);

  const submit = () => {
    // "המעקב בוצע" tells the API the follow-up was done (`at: null`).
    if (choice === 'done') {
      action.run(async () => {
        await scheduleLeadFollowUp(api, lead.id, { at: null });
        onClose();
        reload();
      }, DONE);
      return;
    }
    const at = followInstant(choice, typedDate, typedTime);
    if (at === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    action.run(async () => {
      await scheduleLeadFollowUp(api, lead.id, { at });
      onClose();
      reload();
    }, DONE);
  };

  return (
    <BottomSheet
      visible={visible}
      title={title}
      explanation={explanation}
      submitLabel="שמירת המעקב"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      onSubmit={submit}
      onClose={onClose}
    >
      <FollowChoiceFields
        choice={choice}
        setChoice={setChoice}
        typedDate={typedDate}
        setTypedDate={setTypedDate}
        typedTime={typedTime}
        setTypedTime={setTypedTime}
        invalid={invalid}
        busy={action.busy}
        extraOptions={
          lead.next_follow_up_at === null ? [] : [{ value: 'done', label: 'המעקב בוצע' }]
        }
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

function AssignSheet({
  lead,
  employees,
  visible,
  action,
  onClose,
  reload,
}: {
  lead: LeadDetail;
  employees: EmployeeSummary[];
  visible: boolean;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [assignee, setAssignee] = useState<string | null>(lead.assigned_employee_id);

  return (
    <BottomSheet
      visible={visible}
      title="שיוך אחראי"
      explanation="מי מטפל בליד מעכשיו; המערכת אינה משייכת לבד."
      submitLabel="שיוך"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      onSubmit={() => {
        action.run(async () => {
          await assignLead(api, lead.id, { assigned_employee_id: assignee });
          onClose();
          reload();
        }, DONE);
      }}
      onClose={onClose}
    >
      <ClosedSelect
        label="אחראי"
        options={[
          { value: '', label: 'ללא אחראי' },
          ...employees.map((employee) => ({ value: employee.id, label: employee.full_name })),
        ]}
        value={assignee ?? ''}
        onChange={(next) => setAssignee(next === '' ? null : next)}
        placeholder="ללא אחראי"
        disabled={action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/** Two lines about what was said, straight into the timeline. */
function NoteSheet({
  lead,
  visible,
  action,
  onClose,
  reload,
}: {
  lead: LeadDetail;
  visible: boolean;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [body, setBody] = useState('');

  return (
    <BottomSheet
      visible={visible}
      title="הערה מהירה"
      explanation="נרשמת בהיסטוריה של הליד, עם השעה ומי כתב."
      submitLabel="שמירת הערה"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      submitDisabled={body.trim() === ''}
      onSubmit={() => {
        action.run(async () => {
          await addLeadNote(api, lead.id, { body: body.trim() });
          setBody('');
          onClose();
          reload();
        }, DONE);
      }}
      onClose={onClose}
    >
      <Field
        label="מה נאמר"
        value={body}
        onChangeText={setBody}
        multiline
        editable={!action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/**
 * A quote on the lead: the same quote rules as a site's, and billable only
 * once the lead has a site, which happens at conversion.
 */
function QuoteSheet({
  lead,
  visible,
  action,
  onClose,
  reload,
}: {
  lead: LeadDetail;
  visible: boolean;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [description, setDescription] = useState('');
  const [agreedPrice, setAgreedPrice] = useState('');
  const [isStandard, setIsStandard] = useState(true);

  return (
    <BottomSheet
      visible={visible}
      title="פתיחת הצעת מחיר"
      explanation="נרשמת על הליד; ניתנת לחיוב רק אחרי ההמרה ללקוח."
      submitLabel="פתיחת הצעה"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      submitDisabled={description.trim() === ''}
      onSubmit={() => {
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
          onClose();
          reload();
        }, DONE);
      }}
      onClose={onClose}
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
      <ClosedSelect
        label="תמחור"
        options={[
          { value: 'standard', label: 'מחיר לפי מחירון' },
          { value: 'special', label: 'מחיר מיוחד' },
        ]}
        value={isStandard ? 'standard' : 'special'}
        onChange={(next) => setIsStandard(next !== 'special')}
        disabled={action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/** The editable details, all of them, saved together against the version the screen was read from. */
function EditSheet({
  lead,
  visible,
  action,
  onClose,
  reload,
}: {
  lead: LeadDetail;
  visible: boolean;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [businessName, setBusinessName] = useState(lead.business_name);
  const [contactName, setContactName] = useState(lead.contact_name ?? '');
  const [phone, setPhone] = useState(lead.phone ?? '');
  const [email, setEmail] = useState(lead.email ?? '');
  const [address, setAddress] = useState(lead.address ?? '');
  const [serviceArea, setServiceArea] = useState(lead.service_area ?? '');
  const [source, setSource] = useState<LeadSource>(lead.source);
  const [notes, setNotes] = useState(lead.notes ?? '');

  return (
    <BottomSheet
      visible={visible}
      title="עריכת פרטי הליד"
      explanation="הטופס שומר את כל השדות יחד; שדה שנמחק — נמחק."
      submitLabel="שמירת הפרטים"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      submitDisabled={businessName.trim() === ''}
      onSubmit={() => {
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
            // The version the screen was rendered from: a lead that changed
            // while it was open is refused rather than overwritten.
            expected_version: lead.version,
          });
          onClose();
          reload();
        }, DONE);
      }}
      onClose={onClose}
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
      <ClosedSelect
        label="מקור"
        options={LEAD_SOURCES.map((value) => ({ value, label: LEAD_SOURCE_LABELS[value] }))}
        value={source}
        onChange={(next) => {
          const found = LEAD_SOURCES.find((value) => value === next);
          if (found !== undefined) setSource(found);
        }}
        disabled={action.busy}
      />
      <Field
        label="הערות"
        value={notes}
        onChangeText={setNotes}
        multiline
        editable={!action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/** Closing without a deal. The reason is required, and the server holds it to that. */
function LoseSheet({
  lead,
  visible,
  action,
  onClose,
  reload,
}: {
  lead: LeadDetail;
  visible: boolean;
  action: ActionState;
  onClose: () => void;
  reload: () => void;
}) {
  const { api } = useSession();
  const [reason, setReason] = useState('');

  return (
    <BottomSheet
      visible={visible}
      title="סגירה ללא עסקה"
      explanation="חובה לציין סיבה: צנרת מלאה בלידים שהתקררו בלי שאיש רשם למה היא הדבר היחיד ש-CRM לא יכול להרשות לעצמו."
      tone="danger"
      submitLabel="סגירה ללא עסקה"
      cancelLabel="חזרה לליד"
      busy={action.busy}
      submitDisabled={reason.trim() === ''}
      onSubmit={() => {
        action.run(async () => {
          await changeLeadStage(api, lead.id, { stage: 'lost', lost_reason: reason.trim() });
          onClose();
          reload();
        }, DONE);
      }}
      onClose={onClose}
    >
      <Field label="הסיבה" value={reason} onChangeText={setReason} editable={!action.busy} />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

/** The activity timeline, folded into one row that says how much it holds. */
function History({ activities }: { activities: LeadActivity[] }) {
  if (activities.length === 0) return <Text style={styles.hint}>אין עדיין היסטוריה.</Text>;

  return (
    <CollapsedRow title={`היסטוריה (${String(activities.length)})`}>
      {activities.map((activity) => {
        const detail = describeChange(activity.previous_value, activity.new_value);
        return (
          <View key={activity.id} style={styles.historyItem}>
            <Text style={styles.historyTitle}>
              {activity.activity_type === 'call_logged'
                ? `שיחה · ${callOutcomeLabel(activity.new_value)}`
                : LEAD_ACTIVITY_LABELS[activity.activity_type]}
            </Text>
            <Text style={styles.hint}>
              {formatInstant(activity.occurred_at)}
              {activity.actor_name === null ? '' : ` · ${activity.actor_name}`}
              {detail === null ? '' : ` · ${detail}`}
            </Text>
            {activity.body === null ? null : <Text style={styles.body}>{activity.body}</Text>}
          </View>
        );
      })}
    </CollapsedRow>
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
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: { fontSize: T.help, textAlign: 'right', color: palette.successText },
  badges: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  callRow: { flexDirection: 'row-reverse', gap: 8 },
  callItem: { flexGrow: 1, flexBasis: 0, justifyContent: 'center' },
  historyItem: { gap: 2, paddingVertical: 6 },
  historyTitle: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});

/** The outcome a call entry carries, in words. */
function callOutcomeLabel(value: unknown): string {
  const outcome =
    typeof value === 'object' && value !== null && 'outcome' in value ? String(value.outcome) : '';
  return (LEAD_CALL_OUTCOME_LABELS as Readonly<Record<string, string>>)[outcome] ?? 'שיחה';
}
