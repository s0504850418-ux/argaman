import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createLead, listEmployees, listLeads } from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import { Badge, Button, Card, Chip, Field, Row, useAsync, useSession } from '@argaman/mobile-core';
import {
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGES,
  LEAD_STAGE_LABELS,
} from '@argaman/shared-types';
import type { LeadSource, LeadStage } from '@argaman/shared-types';

import { FilterRow, FormCard, OwnerOnly, PagedList, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, useAction, usePagedList } from '@/lib/staff';

import { followUpLabel } from '@/lib/crm-helpers';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Every lead, filtered the way somebody actually asks for them — the web's
 * `/crm/leads` on the owner's phone (DECISIONS.md section 18).
 *
 * The chips are the questions the office puts to this list — which stage,
 * whose, what needs chasing — and each is one tap. The search box is one
 * field over name, contact, telephone, address and e-mail, because a person
 * searching for a lead knows one of those and rarely knows which. The filters
 * may arrive in the route: the dashboard's tiles open the list already
 * filtered, by the same rule that builds the web's links.
 *
 * Creating one asks for a business name and nothing else. A lead forwarded
 * from WhatsApp may carry nothing more for a day, and a form that demanded a
 * telephone number would produce either a lost lead or an invented number.
 * It opens from the "ליד חדש" button at the top of the list (owner
 * instruction, part F, 2026-09-27); `new=1` in the route opens it already.
 */

type FollowUp = 'today' | 'overdue' | 'scheduled';

function isStage(value: string | undefined): value is LeadStage {
  return value !== undefined && (LEAD_STAGES as readonly string[]).includes(value);
}

function isSource(value: string | undefined): value is LeadSource {
  return value !== undefined && (LEAD_SOURCES as readonly string[]).includes(value);
}

function isFollowUp(value: string | undefined): value is FollowUp {
  return value === 'today' || value === 'overdue' || value === 'scheduled';
}

export default function StaffLeadsScreen() {
  return (
    <OwnerOnly>
      <LeadsList />
    </OwnerOnly>
  );
}

function LeadsList() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{
    stage?: string;
    source?: string;
    follow_up?: string;
    unassigned?: string;
    open_only?: string;
    q?: string;
    new?: string;
  }>();
  const [adding, setAdding] = useState(params.new === '1');

  const [stage, setStage] = useState<LeadStage | null>(isStage(params.stage) ? params.stage : null);
  const [source, setSource] = useState<LeadSource | null>(
    isSource(params.source) ? params.source : null,
  );
  const [followUp, setFollowUp] = useState<FollowUp | null>(
    isFollowUp(params.follow_up) ? params.follow_up : null,
  );
  const [unassigned, setUnassigned] = useState(params.unassigned === '1');
  // The list follows the link rather than assuming: "no owner" always arrives
  // with open_only, and the tile for it is built by the same helper.
  const [openOnly, setOpenOnly] = useState(params.open_only === '1');
  const [q, setQ] = useState(params.q ?? '');
  const [applied, setApplied] = useState(params.q ?? '');

  // Every tab on the web is a link carrying the search and one filter, so
  // choosing one drops the others; the same here.
  const choose = (next: {
    stage?: LeadStage;
    followUp?: FollowUp;
    unassigned?: boolean;
    q?: string;
  }) => {
    setStage(next.stage ?? null);
    setSource(null);
    setFollowUp(next.followUp ?? null);
    setUnassigned(next.unassigned === true);
    setOpenOnly(next.unassigned === true);
    if (next.q !== undefined) setApplied(next.q);
  };

  const leads = usePagedList(
    (cursor) =>
      listLeads(api, {
        stage: stage ?? undefined,
        source: source ?? undefined,
        follow_up: followUp ?? undefined,
        unassigned: unassigned ? true : undefined,
        open_only: openOnly ? true : undefined,
        q: applied === '' ? undefined : applied,
        cursor,
        limit: PAGE_LIMIT,
      }),
    [api, stage, source, followUp, unassigned, openOnly, applied],
  );

  // The picker is the poorer for a refused staff list; the leads are not.
  const employeesLoad = useCallback(
    () => listEmployees(api).catch(() => [] as EmployeeSummary[]),
    [api],
  );
  const employees = useAsync(employeesLoad, [api]);

  const nothingChosen = stage === null && followUp === null && !unassigned && !openOnly;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        חיפוש אחד על שם העסק, איש הקשר, הטלפון, הכתובת והדוא״ל — כי מי שמחפש ליד יודע אחד מהם ולא
        תמיד יודע איזה.
      </Text>

      <Button
        label={adding ? 'ביטול' : 'ליד חדש'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? (
        <CreateLeadCard
          employees={employees.data ?? []}
          onCreated={(id) => {
            setAdding(false);
            leads.reload();
            // Straight to the lead that was just opened, because the next act —
            // a call, a note, a follow-up — is always on that screen.
            router.push(`/staff/crm/leads/${id}`);
          }}
        />
      ) : null}

      <Button
        label="מה דורש טיפול היום"
        tone="secondary"
        onPress={() => router.push('/staff/crm')}
      />

      <Field
        label="חיפוש"
        value={q}
        onChangeText={setQ}
        placeholder="שם, איש קשר, טלפון או כתובת"
        onSubmitEditing={() => choose({ q: q.trim() })}
      />
      <Button label="חיפוש" tone="secondary" onPress={() => choose({ q: q.trim() })} />

      <FilterRow>
        <Chip label="הכול" active={nothingChosen} onPress={() => choose({})} />
        <Chip
          label="באיחור"
          active={followUp === 'overdue'}
          onPress={() => choose({ followUp: 'overdue' })}
        />
        <Chip
          label="להיום"
          active={followUp === 'today'}
          onPress={() => choose({ followUp: 'today' })}
        />
        <Chip label="ללא אחראי" active={unassigned} onPress={() => choose({ unassigned: true })} />
      </FilterRow>

      <FilterRow>
        {LEAD_STAGES.map((value) => (
          <Chip
            key={value}
            label={LEAD_STAGE_LABELS[value]}
            active={stage === value}
            onPress={() => choose({ stage: value })}
          />
        ))}
      </FilterRow>

      <PagedList state={leads} empty="אין לידים שעונים על הסינון הזה." notLoaded="הלידים לא נטענו.">
        {(items) =>
          items.map((lead) => (
            <Card key={lead.id} onPress={() => router.push(`/staff/crm/leads/${lead.id}`)}>
              <Text style={styles.title}>{lead.business_name}</Text>
              <Row label="איש קשר" value={lead.contact_name ?? '—'} />
              <Row label="טלפון" value={lead.phone ?? '—'} />
              <Row label="מקור" value={LEAD_SOURCE_LABELS[lead.source]} />
              <Row label="שלב" value={LEAD_STAGE_LABELS[lead.stage]} />
              <Row label="אחראי" value={lead.assigned_employee_name ?? 'ללא אחראי'} />
              <Badge label={followUpLabel(lead)} />
            </Card>
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

/** Opening a lead: a business name, and whatever else the first conversation gave. */
function CreateLeadCard({
  employees,
  onCreated,
}: {
  employees: EmployeeSummary[];
  onCreated: (id: string) => void;
}) {
  const { api } = useSession();
  const action = useAction();

  const [businessName, setBusinessName] = useState('');
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  // The web's select opens on its first option, which is this one.
  const [source, setSource] = useState<LeadSource>('website');
  const [assignee, setAssignee] = useState<string | null>(null);
  const [notes, setNotes] = useState('');

  const submit = () => {
    action.run(async () => {
      const lead = await createLead(api, {
        business_name: businessName.trim(),
        contact_name: optional(contactName),
        phone: optional(phone),
        email: optional(email),
        address: optional(address),
        source,
        notes: optional(notes),
        assigned_employee_id: assignee,
      });
      onCreated(lead.id);
    }, 'הליד נשמר.');
  };

  return (
    <FormCard
      title="פתיחת ליד"
      description="שם העסק הוא השדה היחיד שחובה למלא. אפשר להשלים את השאר אחרי השיחה הראשונה."
      action={action}
      submitLabel="פתיחת ליד"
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
      <Field
        label="טלפון (נשמר כפי שהוקלד. אין צורך לנרמל.)"
        value={phone}
        onChangeText={setPhone}
        editable={!action.busy}
      />
      <Field
        label="דוא״ל"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        editable={!action.busy}
      />
      <Field
        label="כתובת או אזור"
        value={address}
        onChangeText={setAddress}
        editable={!action.busy}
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
      <Picker
        label="אחראי"
        emptyLabel="ללא אחראי — אפשר לשייך אחר כך"
        options={employees.map((employee) => ({ value: employee.id, label: employee.full_name }))}
        value={assignee}
        onChange={setAssignee}
        disabled={action.busy}
      />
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

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  label: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
