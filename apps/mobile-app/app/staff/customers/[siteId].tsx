import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  createInternalNote,
  getSite,
  getSitePlan,
  listCustomerUsers,
  listEmployees,
  listInternalNotes,
  listSiteMaintenancePlan,
  updateSite,
} from '@argaman/api-client';
import type {
  CustomerUserSummary,
  InternalNote,
  SitePlanHistory,
  SiteSummary,
} from '@argaman/api-client';
import {
  OWNER_CONTACT_LABEL,
  upcomingVersionLine,
  versionPeriodLabel,
  versionStatusLabel,
  weekdayName,
} from '@argaman/client-core';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  Card,
  ClosedSelect,
  ErrorPanel,
  FactsCard,
  Field,
  ListRow,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
  formatLocalTime,
  formatMinutes,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { ContractTermsBlock, QuotaBlock } from '@/components/catalog-work';
import {
  ACCOUNT_STATUS_LABELS,
  CUSTOMER_USER_ROLE_LABELS,
  PLAN_TYPE_LABELS,
  SITE_STATUS_LABELS,
  VISIT_FREQUENCY_LABELS,
  hebrewCount,
  labelFor,
} from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One site, in the entity-screen template (round 2b item 10א): the facts in
 * one card, the plan and the people always visible, the ways deeper in as
 * rows, and every change a row under "עוד פעולות" opening one sheet.
 * Changing or freezing the plan is its own screen, as on the web
 * (`/staff/plans/[siteId]`), reached from its row here.
 *
 * The internal notes are this card's short history: the latest two or three
 * on the screen, "הכול" for the rest, and adding one is a sheet.
 */
interface SitePage {
  site: SiteSummary;
  plan: SitePlanHistory | null;
  notes: InternalNote[] | null;
  users: CustomerUserSummary[] | null;
  /** Active preventive-maintenance rows (round 2d part 2); null when refused. */
  maintenanceRowCount: number | null;
}

export default function StaffSiteScreen() {
  return (
    <OwnerOnly>
      <SiteDetail />
    </OwnerOnly>
  );
}

function SiteDetail() {
  const { api } = useSession();
  const { siteId } = useLocalSearchParams<{ siteId: string }>();

  const load = useCallback(async (): Promise<SitePage> => {
    const site = await getSite(api, siteId);
    // Each read is allowed to fail on its own: a site with no plan yet simply
    // has none, and a refused read costs its section rather than the screen.
    const [plan, notes, users, maintenanceRows] = await Promise.all([
      getSitePlan(api, siteId).catch(() => null),
      listInternalNotes(api, siteId).catch(() => null),
      listCustomerUsers(api, { site_id: siteId }).catch(() => null),
      listSiteMaintenancePlan(api, siteId).catch(() => null),
    ]);
    return {
      site,
      plan,
      notes,
      users,
      maintenanceRowCount:
        maintenanceRows === null ? null : maintenanceRows.filter((row) => row.active).length,
    };
  }, [api, siteId]);
  const state = useAsync(load, [api, siteId]);

  return (
    <Loaded state={state} notFound="הסניף לא נמצא.">
      {(page) => <SiteBody page={page} reload={state.reload} />}
    </Loaded>
  );
}

/** The latest notes shown before "הכול" opens the rest. */
const NOTES_SHOWN = 3;

type Sheet = 'technician' | 'note' | 'edit' | null;

function SiteBody({ page, reload }: { page: SitePage; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();
  const { site, plan, notes, users, maintenanceRowCount } = page;
  const { actor } = useSession();

  const noteAction = useAction();
  const editAction = useAction();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [noteBody, setNoteBody] = useState('');
  const [name, setName] = useState(site.name);
  const [address, setAddress] = useState(site.address);
  const [serviceArea, setServiceArea] = useState(site.service_area ?? '');
  const [contactName, setContactName] = useState(site.contact_name ?? '');
  const [contactPhone, setContactPhone] = useState(site.contact_phone ?? '');
  const [allNotes, setAllNotes] = useState(false);

  const openSheet = (which: Exclude<Sheet, null>) => {
    noteAction.clear();
    editAction.clear();
    setSheet(which);
  };

  const addNote = () => {
    noteAction.run(async () => {
      await createInternalNote(api, site.id, { body: noteBody.trim() });
      setNoteBody('');
      setSheet(null);
      reload();
    }, 'ההערה נשמרה.');
  };

  const saveSite = () => {
    editAction.run(async () => {
      await updateSite(api, site.id, {
        name: optional(name),
        address: optional(address),
        service_area: optional(serviceArea),
        // Absent is "unchanged" for these two; empty clears them.
        contact_name: optional(contactName),
        contact_phone: optional(contactPhone),
      });
      setSheet(null);
      reload();
    }, 'פרטי הסניף נשמרו.');
  };

  const shownNotes = notes === null ? null : allNotes ? notes : notes.slice(0, NOTES_SHOWN);

  const hasContact =
    (site.contact_name != null && site.contact_name !== '') ||
    (site.contact_phone != null && site.contact_phone !== '');

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* 1. What it is: the site, its state in words, one context line —
          the address and area; the business name is said once, in the
          "לקוח" row, which is the link to its card (round 2c item 3). */}
      <Text style={styles.heading}>{site.name}</Text>
      <Badge label={labelFor(SITE_STATUS_LABELS, site.status)} />
      <Text style={styles.hint}>
        {site.service_area == null || site.service_area === ''
          ? site.address
          : `${site.address} · ${site.service_area}`}
      </Text>

      {/* 2. One card of facts. An empty contact is not shown as dashes —
          the one action beneath the card offers to add it. */}
      <FactsCard>
        <Row
          label="לקוח"
          value={
            <Pressable
              accessibilityRole="link"
              onPress={() => router.push(`/staff/customers/c/${site.customer_id}`)}
            >
              <Text style={styles.link}>{site.customer_name}</Text>
            </Pressable>
          }
        />
        {site.has_open_sos === true ? (
          <Row
            label="קריאת חירום"
            value={
              <View
                accessibilityLabel="קריאת חירום פתוחה"
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 5,
                  backgroundColor: palette.errText,
                  alignSelf: 'flex-end',
                }}
              />
            }
          />
        ) : null}
        <Row label="אזור שירות" value={orDash(site.service_area)} />
        {site.contact_name == null || site.contact_name === '' ? null : (
          <Row label="איש קשר בסניף" value={site.contact_name} />
        )}
        {site.contact_phone == null || site.contact_phone === '' ? null : (
          <Row label="טלפון איש הקשר" value={<PhoneLink phone={site.contact_phone} />} />
        )}
        {/* No contact of the branch's own: the BUSINESS OWNER, labelled so
            (owner decision, finding 1, 2026-10-01). */}
        {hasContact || site.owner_contact_name == null ? null : (
          <Row label={OWNER_CONTACT_LABEL} value={site.owner_contact_name} />
        )}
        {hasContact || site.owner_contact_phone == null ? null : (
          <Row
            label={`טלפון ${OWNER_CONTACT_LABEL}`}
            value={<PhoneLink phone={site.owner_contact_phone} />}
          />
        )}
        <Row
          label="טכנאי קבוע"
          value={
            site.default_technician_id == null ? (
              <Pressable accessibilityRole="button" onPress={() => openSheet('technician')}>
                <Text style={styles.link}>לא נקבע</Text>
              </Pressable>
            ) : (
              regularTechnicianLabel(site)
            )
          }
        />
      </FactsCard>
      {hasContact ? null : (
        <ActionRow
          title="הוספת איש קשר"
          explanation="שם וטלפון של איש הקשר בסניף"
          onPress={() => openSheet('edit')}
        />
      )}

      {noteAction.done === null ? null : <Text style={styles.done}>{noteAction.done}</Text>}
      {editAction.done === null ? null : <Text style={styles.done}>{editAction.done}</Text>}

      {/* The deeper screens, as rows: each is a full screen of its own. */}
      <ActionRow
        title="תקלה חדשה"
        explanation="פתיחת תקלה לסניף הזה"
        onPress={() => router.push(`/staff/tickets/new?site_id=${site.id}`)}
      />
      <ActionRow
        title="כספי הסניף"
        explanation="החיובים, התשלומים והיתרה של הסניף"
        onPress={() => router.push(`/staff/finance/sites/${site.id}`)}
      />
      <ActionRow
        title="הביקורים של הסניף"
        explanation="לוח הביקורים, מסונן לסניף הזה"
        onPress={() => router.push(`/staff/visits?site_id=${site.id}`)}
      />
      <ActionRow
        title="התקלות של הסניף"
        explanation="רשימת התקלות, מסוננת לסניף הזה"
        onPress={() => router.push(`/staff/tickets?site_id=${site.id}`)}
      />
      <ActionRow
        title="מסלול הסניף, שינוי והקפאה"
        explanation="שינוי המסלול, הקפאתו ויצירת ביקורים — מסך נפרד"
        onPress={() => router.push(`/staff/plans/${site.id}`)}
      />
      <ActionRow
        title={
          maintenanceRowCount === null || maintenanceRowCount === 0
            ? 'תוכנית תחזוקה מונעת'
            : `תוכנית תחזוקה מונעת · ${hebrewCount(maintenanceRowCount, 'שורה אחת', 'שורות')}`
        }
        explanation="מה נבדק בכל ביקור, כל כמה זמן ובאיזו כמות — לפי ההסכם עם הלקוח"
        onPress={() => router.push(`/staff/maintenance-plan/${site.id}`)}
      />

      {/* 3. Visible state: the plan in force, the quota, the contract terms. */}
      <PlanSection plan={plan} />

      {/* The month's quota: plan hours less the actual time of completed visits (§40). */}
      <QuotaBlock siteId={site.id} showEntries={false} />

      {/* The site's contract terms: management only (§37); the new-version
          form opens from its row. */}
      {actor?.actor_type === 'employee' && actor.role === 'owner_admin' ? (
        <ContractTermsBlock siteId={site.id} entry="row" />
      ) : null}

      {/* 6. The short history this card has: the latest internal notes. */}
      <Heading
        title="הערות פנימיות"
        description="הערות אלה גלויות לצוות ארגמן בלבד ואינן מגיעות לעולם אל הלקוח שהן עוסקות בו."
      />
      {notes === null ? (
        <Note>אין לך הרשאה לקרוא הערות פנימיות.</Note>
      ) : notes.length === 0 ? (
        <Text style={styles.hint}>אין הערות פנימיות לסניף הזה.</Text>
      ) : (
        <>
          {(shownNotes ?? []).map((note) => (
            <Text key={note.id} style={styles.historyLine}>
              {formatInstant(note.created_at)} · {note.created_by_name} — {note.body}
            </Text>
          ))}
          {notes.length > NOTES_SHOWN ? (
            <Button
              label={allNotes ? 'פחות' : `הכול (${String(notes.length)})`}
              tone="ghost"
              size="sm"
              onPress={() => setAllNotes((value) => !value)}
            />
          ) : null}
        </>
      )}

      <Heading title="משתמשי הלקוח" description="מי מטעם הלקוח יכול לראות את הסניף הזה." />
      {users === null ? (
        <Note>אין לך הרשאה לראות את משתמשי הלקוח.</Note>
      ) : users.length === 0 ? (
        <Text style={styles.hint}>אין משתמשי לקוח לסניף הזה.</Text>
      ) : (
        users.map((user) => (
          <ListRow
            key={user.id}
            title={user.full_name}
            badge={labelFor(ACCOUNT_STATUS_LABELS, user.status)}
            badgeTone={user.status === 'active' ? 'done' : 'cancelled'}
            line2={`${labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)} · ${orDash(user.phone)}`}
            onPress={() => router.push(`/staff/customer-users/${user.id}`)}
          />
        ))
      )}

      {/* 5. The changes: rows, each opening one sheet. Nothing here destroys. */}
      <SectionTitle>עוד פעולות</SectionTitle>
      <ActionRow
        title="החלפת הטכנאי הקבוע"
        explanation="ביקורים עתידיים שהמערכת שיבצה עוברים לטכנאי החדש"
        onPress={() => openSheet('technician')}
      />
      {notes === null ? null : (
        <ActionRow
          title="הוספת הערה פנימית"
          explanation="גלויה לצוות ארגמן בלבד · לא ללקוח"
          onPress={() => openSheet('note')}
        />
      )}
      <ActionRow
        title="עריכת פרטי הסניף"
        explanation="שם, כתובת, אזור ואיש קשר · הסטטוס משתנה רק דרך הקפאה או ארכוב"
        onPress={() => openSheet('edit')}
      />

      {sheet === 'technician' ? (
        <RegularTechnicianSheet
          site={site}
          onClose={() => setSheet(null)}
          onSaved={() => {
            setSheet(null);
            reload();
          }}
        />
      ) : null}

      <BottomSheet
        visible={sheet === 'note'}
        title="הוספת הערה פנימית"
        explanation="ההערה גלויה לצוות ארגמן בלבד ואינה מגיעה לעולם אל הלקוח."
        submitLabel="שמירת ההערה"
        cancelLabel="חזרה לסניף"
        busy={noteAction.busy}
        submitDisabled={noteBody.trim() === ''}
        onSubmit={addNote}
        onClose={() => setSheet(null)}
      >
        <Field
          label="תוכן ההערה"
          value={noteBody}
          onChangeText={setNoteBody}
          multiline
          editable={!noteAction.busy}
        />
        {noteAction.error === null ? null : (
          <ErrorPanel message={noteAction.error} reference={noteAction.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'edit'}
        title="עריכת פרטי הסניף"
        explanation="שם, כתובת ואזור ריקים נשארים כפי שהם; איש קשר או טלפון ריקים מתרוקנים."
        submitLabel="שמירת הפרטים"
        cancelLabel="חזרה לסניף"
        busy={editAction.busy}
        onSubmit={saveSite}
        onClose={() => setSheet(null)}
      >
        <Field label="שם הסניף" value={name} onChangeText={setName} editable={!editAction.busy} />
        <Field
          label="כתובת"
          value={address}
          onChangeText={setAddress}
          editable={!editAction.busy}
        />
        <ServiceAreaPicker
          value={serviceArea}
          onChange={setServiceArea}
          disabled={editAction.busy}
        />
        <Field
          label="איש קשר בסניף"
          value={contactName}
          onChangeText={setContactName}
          editable={!editAction.busy}
        />
        <Field
          label="טלפון איש הקשר"
          value={contactPhone}
          onChangeText={setContactPhone}
          editable={!editAction.busy}
        />
        {editAction.error === null ? null : (
          <ErrorPanel message={editAction.error} reference={editAction.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

/** The regular technician as the card reads: the name, "(מושבת)", or "לא נקבע". */
function regularTechnicianLabel(site: SiteSummary): string {
  if (site.default_technician_id == null) return 'לא נקבע';
  const name = site.default_technician_name ?? '—';
  return site.default_technician_active === false ? `${name} (מושבת)` : name;
}

/**
 * "החלפה" of the regular technician, in its sheet: an active technician or
 * senior technician, or nobody. The API moves the future visits the system
 * had given the previous one; a visit assigned by hand stays where it is.
 */
function RegularTechnicianSheet({
  site,
  onClose,
  onSaved,
}: {
  site: SiteSummary;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const load = useCallback(() => listEmployees(api), [api]);
  const staff = useAsync(load, [api]);
  const [choice, setChoice] = useState<string | null>(site.default_technician_id ?? null);

  const technicians = (staff.data ?? []).filter(
    (employee) => employee.role === 'technician' || employee.role === 'senior_technician',
  );
  // "ללא טכנאי קבוע" is a real choice, so it is an option rather than an
  // empty box; the empty string stands for nobody and is sent as null.
  const options = [
    { value: '', label: 'ללא טכנאי קבוע' },
    // The current one stays on the list even if since disabled, so saving
    // without a change does not clear it.
    ...(site.default_technician_id != null &&
    !technicians.some((employee) => employee.id === site.default_technician_id)
      ? [{ value: site.default_technician_id, label: regularTechnicianLabel(site) }]
      : []),
    ...technicians.map((employee) => ({ value: employee.id, label: employee.full_name })),
  ];

  const save = () => {
    action.run(async () => {
      await updateSite(api, site.id, {
        default_technician_id: choice === null || choice === '' ? null : choice,
      });
      onSaved();
    }, 'הטכנאי הקבוע נשמר.');
  };

  return (
    <BottomSheet
      visible
      title="החלפת הטכנאי הקבוע"
      explanation="הביקורים העתידיים שהמערכת שיבצה לטכנאי הקודם יעברו לחדש; ביקור ששובץ ידנית נשאר כפי שהוא."
      submitLabel="שמירת הטכנאי הקבוע"
      cancelLabel="חזרה לסניף"
      busy={action.busy}
      submitDisabled={staff.loading}
      onSubmit={save}
      onClose={onClose}
    >
      {staff.error === null ? null : (
        <ErrorPanel message={staff.error} reference={staff.errorReference} onRetry={staff.reload} />
      )}
      <ClosedSelect
        label="טכנאי קבוע"
        options={options}
        value={choice ?? ''}
        onChange={setChoice}
        disabled={action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

function PlanSection({ plan }: { plan: SitePlanHistory | null }) {
  if (plan === null) {
    return (
      <>
        <SectionTitle>המסלול</SectionTitle>
        <Note>לא ניתן לקרוא את המסלול של הסניף.</Note>
      </>
    );
  }

  const current = plan.current;

  return (
    <>
      <SectionTitle>המסלול</SectionTitle>
      {current === null ? (
        <Note>
          {plan.upcoming === null
            ? 'לסניף אין מסלול בתוקף. הגדרת מסלול, שינוי והקפאה — במסך המסלול, מהשורה שלמעלה.'
            : 'לסניף אין מסלול בתוקף היום.'}
        </Note>
      ) : (
        <Card>
          <Row label="מצב" value={versionStatusLabel(current)} />
          <Row label="סוג" value={labelFor(PLAN_TYPE_LABELS, current.plan_type)} />
          <Row label="ביקורים בחודש" value={String(current.visits_per_month)} />
          <Row label="שעות לביקור" value={current.hours_per_visit} />
          <Row label="מחיר חודשי" value={formatMoney(current.monthly_price)} />
          <Row label="דמי קריאת חירום" value={formatMoney(current.sos_hourly_rate)} />
          <Row
            label="מינימום ביקורים מובטח"
            value={
              current.min_visits_guaranteed === null ? '—' : String(current.min_visits_guaranteed)
            }
          />
          <Row label="בתוקף מ־" value={formatIsoDate(current.valid_from)} />
          <Row label="הערות הנחה" value={orDash(current.discount_notes)} />
        </Card>
      )}
      {/* The next version, announced beside the one in force — by the server's status. */}
      {plan.upcoming === null ? null : (
        <Note>
          {`${upcomingVersionLine(plan.upcoming, 'plan')}: ${String(plan.upcoming.visits_per_month)} ביקורים בחודש, ${plan.upcoming.hours_per_visit} שעות לביקור, ${formatMoney(plan.upcoming.monthly_price)} לחודש.`}
        </Note>
      )}

      {plan.patterns.length === 0 ? null : (
        <>
          <SectionTitle>תבנית הביקורים</SectionTitle>
          {plan.patterns.map((pattern) => (
            <Card key={pattern.id}>
              <Row label="יום" value={weekdayName(pattern.day_of_week)} />
              <Row label="שעה" value={formatLocalTime(pattern.start_time_local)} />
              <Row label="משך" value={formatMinutes(pattern.duration_minutes)} />
              <Row label="תדירות" value={labelFor(VISIT_FREQUENCY_LABELS, pattern.frequency)} />
            </Card>
          ))}
        </>
      )}

      {plan.history.length <= 1 ? null : (
        <>
          <SectionTitle>היסטוריית המסלול</SectionTitle>
          {plan.history.map((version) => (
            <Card key={version.id}>
              <Row label="סוג" value={labelFor(PLAN_TYPE_LABELS, version.plan_type)} />
              <Row label="מחיר חודשי" value={formatMoney(version.monthly_price)} />
              <Row label="מצב" value={versionStatusLabel(version)} />
              <Row label="תקופה" value={versionPeriodLabel(version)} />
              <Row label="סיבת השינוי" value={orDash(version.change_reason)} />
            </Card>
          ))}
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  link: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.blueDeep,
    textAlign: 'left',
    textDecorationLine: 'underline',
  },
  historyLine: { fontSize: T.help, textAlign: 'right', opacity: 0.8, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
