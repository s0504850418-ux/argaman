import { useCallback, useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { createLead, listEmployees, listLeads } from '@argaman/api-client';
import type { EmployeeSummary, ListLeadsParams } from '@argaman/api-client';
import {
  BottomSheet,
  Button,
  ClosedSelect,
  ErrorPanel,
  Field,
  FilterButton,
  FilterSheet,
  ListRow,
  SearchField,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  LEAD_SOURCES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGES,
  LEAD_STAGE_LABELS,
} from '@argaman/shared-types';
import type { LeadSource, LeadStage } from '@argaman/shared-types';

import { OwnerOnly, PagedList } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, useAction, usePagedList } from '@/lib/staff';

import { followUpLabel } from '@/lib/crm-helpers';

import { palette } from '@argaman/design-tokens';

/**
 * Every lead, in compact three-line rows (round 2c principle 8): who and
 * where they stand, how to reach them, and whose move it is. One search box
 * over name, contact, telephone, address and e-mail; one filter button with
 * the stage, the owner and the urgency. The filters may arrive in the route:
 * the dashboard's tiles open the list already narrowed.
 *
 * Creating one asks for a business name and nothing else, in a sheet the
 * "ליד חדש" button opens (`new=1` in the route opens it already). A lead
 * forwarded from WhatsApp may carry nothing more for a day, and a form that
 * demanded a telephone number would produce either a lost lead or an
 * invented number.
 */

function isStage(value: string | undefined): value is LeadStage {
  return value !== undefined && (LEAD_STAGES as readonly string[]).includes(value);
}

function isSource(value: string | undefined): value is LeadSource {
  return value !== undefined && (LEAD_SOURCES as readonly string[]).includes(value);
}

/** The urgency choice: whose move the list is narrowed to. */
type Urgency = '' | 'overdue' | 'today' | 'unassigned';

interface LeadFilters {
  stage: string;
  assigneeId: string;
  urgency: Urgency;
  source: string;
}

const NO_FILTERS: LeadFilters = { stage: '', assigneeId: '', urgency: '', source: '' };

function countActive(filters: LeadFilters): number {
  return [filters.stage, filters.assigneeId, filters.urgency, filters.source].filter(
    (value) => value !== '',
  ).length;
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

  const fromRoute: LeadFilters = {
    stage: isStage(params.stage) ? params.stage : '',
    assigneeId: '',
    urgency:
      params.unassigned === '1'
        ? 'unassigned'
        : params.follow_up === 'overdue' || params.follow_up === 'today'
          ? params.follow_up
          : '',
    source: isSource(params.source) ? params.source : '',
  };
  const [applied, setApplied] = useState<LeadFilters>(fromRoute);
  const [draft, setDraft] = useState<LeadFilters>(fromRoute);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [q, setQ] = useState(params.q ?? '');
  const [appliedQ, setAppliedQ] = useState(params.q ?? '');

  // The box filters as typed (principle 6); the request follows a breath later.
  useEffect(() => {
    const timer = setTimeout(() => setAppliedQ(q.trim()), 350);
    return () => clearTimeout(timer);
  }, [q]);

  const leads = usePagedList(
    (cursor) => {
      const filterParams: ListLeadsParams = {
        stage: isStage(applied.stage) ? applied.stage : undefined,
        source: isSource(applied.source) ? applied.source : undefined,
        assigned_employee_id: applied.assigneeId === '' ? undefined : applied.assigneeId,
        follow_up:
          applied.urgency === 'overdue' || applied.urgency === 'today'
            ? applied.urgency
            : undefined,
        // "No owner" always means "no owner and still open" (the dashboard's rule).
        unassigned: applied.urgency === 'unassigned' ? true : undefined,
        open_only: applied.urgency === 'unassigned' ? true : undefined,
        q: appliedQ === '' ? undefined : appliedQ,
        cursor,
        limit: PAGE_LIMIT,
      };
      return listLeads(api, filterParams);
    },
    [api, applied, appliedQ],
  );

  // The picker is the poorer for a refused staff list; the leads are not.
  const employeesLoad = useCallback(
    () => listEmployees(api).catch(() => [] as EmployeeSummary[]),
    [api],
  );
  const employees = useAsync(employeesLoad, [api]);

  const edit = (change: Partial<LeadFilters>) => setDraft((current) => ({ ...current, ...change }));

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Button label="ליד חדש" onPress={() => setAdding(true)} />
      <CreateLeadSheet
        visible={adding}
        employees={employees.data ?? []}
        onClose={() => setAdding(false)}
        onCreated={(id) => {
          setAdding(false);
          leads.reload();
          // Straight to the lead that was just opened, because the next act —
          // a call, a note, a follow-up — is always on that screen.
          router.push(`/staff/crm/leads/${id}`);
        }}
      />

      <View style={styles.topRow}>
        <View style={styles.search}>
          <SearchField value={q} onChangeText={setQ} placeholder="שם, איש קשר, טלפון או כתובת" />
        </View>
        <FilterButton activeCount={countActive(applied)} onPress={() => setSheetOpen(true)} />
      </View>

      <FilterSheet
        visible={sheetOpen}
        activeCount={countActive(applied)}
        onApply={() => {
          setApplied(draft);
          setSheetOpen(false);
        }}
        onClear={() => {
          setDraft(NO_FILTERS);
          setApplied(NO_FILTERS);
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="שלב"
          options={[
            { value: '', label: 'כל השלבים' },
            ...LEAD_STAGES.map((value) => ({ value, label: LEAD_STAGE_LABELS[value] })),
          ]}
          value={draft.stage}
          onChange={(next) => edit({ stage: next })}
          placeholder="כל השלבים"
        />
        <ClosedSelect
          label="אחראי"
          options={[
            { value: '', label: 'כל האחראים' },
            ...(employees.data ?? []).map((employee) => ({
              value: employee.id,
              label: employee.full_name,
            })),
          ]}
          value={draft.assigneeId}
          onChange={(next) => edit({ assigneeId: next })}
          placeholder="כל האחראים"
        />
        <ClosedSelect
          label="דחיפות"
          options={[
            { value: '', label: 'הכול' },
            { value: 'overdue', label: 'באיחור' },
            { value: 'today', label: 'להיום' },
            { value: 'unassigned', label: 'ללא אחראי' },
          ]}
          value={draft.urgency}
          onChange={(next) => {
            if (next === '' || next === 'overdue' || next === 'today' || next === 'unassigned') {
              edit({ urgency: next });
            }
          }}
          placeholder="הכול"
        />
        <ClosedSelect
          label="מקור"
          options={[
            { value: '', label: 'כל המקורות' },
            ...LEAD_SOURCES.map((value) => ({ value, label: LEAD_SOURCE_LABELS[value] })),
          ]}
          value={draft.source}
          onChange={(next) => edit({ source: next })}
          placeholder="כל המקורות"
        />
      </FilterSheet>

      <PagedList state={leads} empty="אין לידים שעונים על הסינון הזה." notLoaded="הלידים לא נטענו.">
        {(items) =>
          items.map((lead) => (
            <ListRow
              key={lead.id}
              title={lead.business_name}
              badge={LEAD_STAGE_LABELS[lead.stage]}
              line2={`${lead.contact_name ?? '—'} · ${lead.phone ?? '—'}`}
              line3={`${lead.assigned_employee_name ?? 'ללא אחראי'} · ${followUpLabel(lead)}`}
              onPress={() => router.push(`/staff/crm/leads/${lead.id}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

/** Opening a lead: a business name, and whatever else the first conversation gave. */
function CreateLeadSheet({
  visible,
  employees,
  onClose,
  onCreated,
}: {
  visible: boolean;
  employees: EmployeeSummary[];
  onClose: () => void;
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
    <BottomSheet
      visible={visible}
      title="פתיחת ליד"
      explanation="שם העסק הוא השדה היחיד שחובה למלא; את השאר אפשר להשלים אחרי השיחה הראשונה."
      submitLabel="פתיחת ליד"
      cancelLabel="חזרה לרשימה"
      busy={action.busy}
      submitDisabled={businessName.trim() === ''}
      onSubmit={submit}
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
      <ClosedSelect
        label="אחראי"
        options={[
          { value: '', label: 'ללא אחראי — אפשר לשייך אחר כך' },
          ...employees.map((employee) => ({ value: employee.id, label: employee.full_name })),
        ]}
        value={assignee ?? ''}
        onChange={(next) => setAssignee(next === '' ? null : next)}
        placeholder="ללא אחראי — אפשר לשייך אחר כך"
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

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  topRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  search: { flexGrow: 1, flexShrink: 1 },
});
