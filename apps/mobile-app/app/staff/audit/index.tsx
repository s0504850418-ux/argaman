import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listAuditLog, listEmployees } from '@argaman/api-client';
import type { ListAuditParams } from '@argaman/api-client';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Note,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { labelFor } from '@argaman/shared-types';

import { FilterRow, Heading, OwnerOnly, PagedList, Picker } from '@/components/staff-ui';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS } from '@/lib/audit-labels';
import { PAGE_LIMIT, siteLabel, usePagedList, useSites } from '@/lib/staff';

/**
 * The audit trail, as the web's `/audit`.
 *
 * Read when something has gone wrong, so the screen is built for scanning: one
 * card per entry, the actor named rather than identified by a uuid, and the
 * request id kept visible because it is what ties an entry to the server log
 * of the request that caused it.
 *
 * There is nothing to edit here and there never will be. The table refuses
 * UPDATE and DELETE at the database, so this screen has no write of any kind.
 *
 * A day means a day in Jerusalem: the API converts the window explicitly
 * rather than inheriting whatever timezone the connection happens to have, so
 * an entry at ten at night belongs to the day the office thinks it does.
 *
 * The filters are the web's, sent as the same query. The site is chosen from
 * the site list rather than typed as a uuid — the same `site_id` parameter, on
 * a keyboard that has no clipboard of ids to hand. The member of staff and the
 * kind of record are chosen from lists too (owner instruction 7ז, 2026-09-24).
 */
type AuditFilters = Omit<ListAuditParams, 'cursor' | 'limit'>;

const ACTION_OPTIONS = Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const ENTITY_OPTIONS = Object.entries(AUDIT_ENTITY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

export default function StaffAuditScreen() {
  return (
    <OwnerOnly>
      <AuditLog />
    </OwnerOnly>
  );
}

function AuditLog() {
  const { api } = useSession();
  const sites = useSites(api);
  const loadEmployees = useCallback(() => listEmployees(api), [api]);
  const employees = useAsync(loadEmployees, [api]);

  const [action, setAction] = useState<string | null>(null);
  const [entityType, setEntityType] = useState<string | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [actorEmployeeId, setActorEmployeeId] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [override, setOverride] = useState(false);
  const [applied, setApplied] = useState<AuditFilters>({});

  const state = usePagedList(
    (cursor) => listAuditLog(api, { ...applied, cursor, limit: PAGE_LIMIT }),
    [api, applied],
  );

  const apply = () => {
    setApplied({
      action: action ?? undefined,
      entity_type: entityType ?? undefined,
      site_id: siteId ?? undefined,
      actor_employee_id: actorEmployeeId ?? undefined,
      from: isValidIsoDate(from) ? from : undefined,
      to: isValidIsoDate(to) ? to : undefined,
      // Sent only when asked for: the server coerces, and any value is true.
      override_used: override ? true : undefined,
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        רישום בלתי הפיך של פעולות קריטיות. אין כאן עריכה ואין מחיקה — הטבלה אוסרת אותן ברמת בסיס
        הנתונים.
      </Text>

      <Picker
        label="הפעולה"
        emptyLabel="כל הפעולות"
        options={ACTION_OPTIONS}
        value={action}
        onChange={setAction}
      />
      <Picker
        label="סוג הרשומה"
        emptyLabel="כל הסוגים"
        options={ENTITY_OPTIONS}
        value={entityType}
        onChange={setEntityType}
      />
      <Picker
        label="אתר"
        emptyLabel="כל האתרים"
        options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
        value={siteId}
        onChange={setSiteId}
      />
      <Picker
        label="עובד"
        emptyLabel="כל העובדים"
        options={(employees.data ?? []).map((employee) => ({
          value: employee.id,
          label: employee.full_name,
        }))}
        value={actorEmployeeId}
        onChange={setActorEmployeeId}
      />
      <Field label="מתאריך (YYYY-MM-DD, ריק = הכול)" value={from} onChangeText={setFrom} />
      <Field label="עד תאריך (YYYY-MM-DD, ריק = הכול)" value={to} onChangeText={setTo} />
      <FilterRow>
        <Chip
          label="רק פעולות עם גישת-על חריגה"
          active={override}
          onPress={() => setOverride((value) => !value)}
        />
      </FilterRow>
      <Button label="סינון" tone="secondary" onPress={apply} />

      <PagedList
        state={state}
        empty="אין רישומים שעונים על הסינון הזה."
        notLoaded="יומן הפעולות לא נטען."
      >
        {(entries) =>
          entries.map((entry) => (
            <Card key={entry.id}>
              <Text style={styles.title}>{labelFor(AUDIT_ACTION_LABELS, entry.action)}</Text>
              <Row label="מתי" value={formatInstant(entry.occurred_at)} />
              {/*
                A null actor is the system itself — a job, or a database
                default — rather than a person whose name is missing.
              */}
              <Row label="מי" value={entry.actor_name ?? entry.actor_type ?? 'המערכת'} />
              <Row
                label="על מה"
                value={`${labelFor(AUDIT_ENTITY_LABELS, entry.entity_type)}${entry.entity_id === null ? '' : ` · ${entry.entity_id.slice(0, 8)}`}`}
              />
              <Row label="שינוי" value={changedKeys(entry.previous_value, entry.new_value)} />
              <Row
                label="מזהה בקשה"
                value={entry.request_id === null ? '—' : entry.request_id.slice(0, 8)}
              />
              {entry.tenant_boundary_override_used ? <Badge label="גישת-על" /> : null}
            </Card>
          ))
        }
      </PagedList>

      <Heading title="על התאריכים" />
      <Note>
        חלון התאריכים נספר לפי שעון ירושלים. רישום שנוצר בעשר בלילה שייך ליום שבו המשרד חושב שהוא
        נוצר, ולא ליום שאחריו.
      </Note>
    </ScrollView>
  );
}

/**
 * A one-line summary of a JSON change, as the web's `ValueSummary`.
 *
 * The stored values are arbitrary objects, and a card row is the wrong place
 * for a formatted document — so this names the fields that changed and leaves
 * the detail to whoever opens the record itself.
 */
function changedKeys(previous: unknown, next: unknown): string {
  const keys = new Set<string>();
  for (const value of [previous, next]) {
    if (typeof value === 'object' && value !== null) {
      for (const key of Object.keys(value)) keys.add(key);
    }
  }
  return keys.size === 0 ? '—' : [...keys].join(', ');
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
