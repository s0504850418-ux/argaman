import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createInternalNote,
  getSite,
  getSitePlan,
  listCustomerUsers,
  listEmployees,
  listInternalNotes,
  updateSite,
} from '@argaman/api-client';
import type {
  CustomerUserSummary,
  InternalNote,
  SitePlanHistory,
  SiteSummary,
} from '@argaman/api-client';
import {
  upcomingVersionLine,
  versionPeriodLabel,
  versionStatusLabel,
  weekdayName,
} from '@argaman/client-core';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Field,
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
  CUSTOMER_USER_ROLE_LABELS,
  PLAN_TYPE_LABELS,
  SITE_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One site: its plan, its schedule pattern, the staff notes about it, the
 * customer people who may see it, and the way into its visits, tickets and
 * charges. Changing or freezing the plan is its own screen, as on the web
 * (`/staff/plans/[siteId]`), reached from the plan section below.
 *
 * Round 2a (owner instruction, items 4 and 9, 2026-09-29): the branch's
 * contact person and telephone are shown and edited here, and so is its
 * regular technician ("טכנאי קבוע"), with "החלפה".
 */
interface SitePage {
  site: SiteSummary;
  plan: SitePlanHistory | null;
  notes: InternalNote[] | null;
  users: CustomerUserSummary[] | null;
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
    const [plan, notes, users] = await Promise.all([
      getSitePlan(api, siteId).catch(() => null),
      listInternalNotes(api, siteId).catch(() => null),
      listCustomerUsers(api, { site_id: siteId }).catch(() => null),
    ]);
    return { site, plan, notes, users };
  }, [api, siteId]);
  const state = useAsync(load, [api, siteId]);

  return (
    <Loaded state={state} notFound="הסניף לא נמצא.">
      {(page) => <SiteBody page={page} reload={state.reload} />}
    </Loaded>
  );
}

function SiteBody({ page, reload }: { page: SitePage; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();
  const { site, plan, notes, users } = page;
  const { actor } = useSession();

  const noteAction = useAction();
  const editAction = useAction();
  const [noteBody, setNoteBody] = useState('');
  const [name, setName] = useState(site.name);
  const [address, setAddress] = useState(site.address);
  const [serviceArea, setServiceArea] = useState(site.service_area ?? '');
  const [contactName, setContactName] = useState(site.contact_name ?? '');
  const [contactPhone, setContactPhone] = useState(site.contact_phone ?? '');
  const [choosingTechnician, setChoosingTechnician] = useState(false);

  const addNote = () => {
    noteAction.run(async () => {
      await createInternalNote(api, site.id, { body: noteBody.trim() });
      setNoteBody('');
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
      reload();
    }, 'פרטי הסניף נשמרו.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{site.name}</Text>
      <Text style={styles.hint}>
        {site.customer_name} · {site.address}
      </Text>
      <Badge label={labelFor(SITE_STATUS_LABELS, site.status)} />

      <Card>
        <Row label="לקוח" value={site.customer_name} />
        <Row label="כתובת" value={site.address} />
        <Row label="אזור שירות" value={orDash(site.service_area)} />
        <Row label="איש קשר בסניף" value={orDash(site.contact_name)} />
        <Row label="טלפון איש הקשר" value={<PhoneLink phone={site.contact_phone} />} />
        <Row label="טכנאי קבוע" value={regularTechnicianLabel(site)} />
        <Button
          label={choosingTechnician ? 'ביטול ההחלפה' : 'החלפת הטכנאי הקבוע'}
          tone="secondary"
          onPress={() => setChoosingTechnician((value) => !value)}
        />
      </Card>

      {choosingTechnician ? (
        <RegularTechnicianCard
          site={site}
          onSaved={() => {
            setChoosingTechnician(false);
            reload();
          }}
        />
      ) : null}

      <Button
        label="כרטיס הלקוח"
        tone="secondary"
        onPress={() => router.push(`/staff/customers/c/${site.customer_id}`)}
      />
      <Button
        label="חיובים ותשלומים לסניף"
        tone="secondary"
        onPress={() => router.push(`/staff/finance/sites/${site.id}`)}
      />
      <Button
        label="הביקורים של הסניף"
        tone="secondary"
        onPress={() => router.push(`/staff/visits?site_id=${site.id}`)}
      />
      <Button
        label="הקריאות של הסניף"
        tone="secondary"
        onPress={() => router.push(`/staff/tickets?site_id=${site.id}`)}
      />

      <PlanSection plan={plan} />

      {/* The month's quota: plan hours less the actual time of completed visits (§40). */}
      <QuotaBlock siteId={site.id} showEntries={false} />

      {/* The site's contract terms: management only (§37). */}
      {actor?.actor_type === 'employee' && actor.role === 'owner_admin' ? (
        <ContractTermsBlock siteId={site.id} />
      ) : null}
      <Button
        label="מסלול הסניף, שינוי והקפאה"
        tone="secondary"
        onPress={() => router.push(`/staff/plans/${site.id}`)}
      />

      <Heading
        title="הערות פנימיות"
        description="הערות אלה גלויות לצוות ארגמן בלבד ואינן מגיעות לעולם אל הלקוח שהן עוסקות בו."
      />
      {notes === null ? (
        <Note>אין לך הרשאה לקרוא הערות פנימיות.</Note>
      ) : (
        <>
          {notes.length === 0 ? (
            <Text style={styles.hint}>אין הערות פנימיות לסניף הזה.</Text>
          ) : (
            notes.map((note) => (
              <Card key={note.id}>
                <Text style={styles.body}>{note.body}</Text>
                <Text style={styles.hint}>
                  {note.created_by_name} · {formatInstant(note.created_at)}
                </Text>
              </Card>
            ))
          )}
          <FormCard
            title="הוספת הערה"
            action={noteAction}
            submitLabel="שמירה"
            onSubmit={addNote}
            disabled={noteBody.trim() === ''}
          >
            <Field
              label="תוכן ההערה"
              value={noteBody}
              onChangeText={setNoteBody}
              multiline
              editable={!noteAction.busy}
            />
          </FormCard>
        </>
      )}

      <Heading title="משתמשי הלקוח" description="מי מטעם הלקוח יכול לראות את הסניף הזה." />
      {users === null ? (
        <Note>אין לך הרשאה לראות את משתמשי הלקוח.</Note>
      ) : users.length === 0 ? (
        <Text style={styles.hint}>אין משתמשי לקוח לסניף הזה.</Text>
      ) : (
        users.map((user) => (
          <Card key={user.id}>
            <Text style={styles.title}>{user.full_name}</Text>
            <Row label="תפקיד" value={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)} />
            <Row label="טלפון" value={<PhoneLink phone={user.phone} />} />
            <Row label="דואר אלקטרוני" value={orDash(user.email)} />
            <Row label="מצב" value={user.status} />
          </Card>
        ))
      )}

      <FormCard
        title="עריכת פרטי הסניף"
        description="שם, כתובת ואזור ריקים נשארים כפי שהם; איש קשר או טלפון ריקים מתרוקנים. הסטטוס משתנה רק דרך הקפאה או ארכוב הלקוח, ולא כאן."
        action={editAction}
        submitLabel="שמירה"
        onSubmit={saveSite}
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
      </FormCard>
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
 * "החלפה" of the regular technician: an active technician or senior
 * technician, or nobody. The API moves the future visits the system had given
 * the previous one; a visit assigned by hand stays where it is.
 */
function RegularTechnicianCard({ site, onSaved }: { site: SiteSummary; onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const load = useCallback(() => listEmployees(api), [api]);
  const staff = useAsync(load, [api]);
  const [choice, setChoice] = useState<string | null>(site.default_technician_id ?? null);

  const technicians = (staff.data ?? []).filter(
    (employee) => employee.role === 'technician' || employee.role === 'senior_technician',
  );
  const options = [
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
      await updateSite(api, site.id, { default_technician_id: choice });
      onSaved();
    }, 'הטכנאי הקבוע נשמר.');
  };

  return (
    <FormCard
      title="החלפת הטכנאי הקבוע"
      description="הביקורים העתידיים שהמערכת שיבצה לטכנאי הקודם יעברו לטכנאי החדש, וכל ביקור עתידי שאיש לא שובץ אליו יקבל אותו. ביקור ששובץ ידנית נשאר כפי שהוא."
      action={action}
      submitLabel="שמירה"
      onSubmit={save}
      disabled={staff.loading}
    >
      {staff.error === null ? null : (
        <ErrorPanel message={staff.error} reference={staff.errorReference} onRetry={staff.reload} />
      )}
      <Picker
        label="טכנאי קבוע"
        options={options}
        value={choice}
        onChange={setChoice}
        emptyLabel="ללא טכנאי קבוע"
        disabled={action.busy}
      />
    </FormCard>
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
            ? 'לסניף אין מסלול בתוקף. הגדרת מסלול, שינוי והקפאה — במסך המסלול, בכפתור שמתחת.'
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
          <Text style={styles.hint}>
            שינוי מסלול והקפאה — במסך המסלול, בכפתור שמתחת; הביקורים שהם משנים בלוח הביקורים.
          </Text>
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
              <Row label="תדירות" value={pattern.frequency} />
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
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
