import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listAuditLog, listEmployees } from '@argaman/api-client';
import type { ListAuditParams } from '@argaman/api-client';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  Button,
  Card,
  DateField,
  Note,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { labelFor } from '@argaman/shared-types';

import { Heading, OwnerOnly, PagedList, Picker } from '@/components/staff-ui';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS } from '@/lib/audit-labels';
import { PAGE_LIMIT, siteLabel, usePagedList, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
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
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        רישום של פעולות חשובות: מי עשה מה ומתי. אי אפשר לערוך או למחוק רישום.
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
        label="סניף"
        emptyLabel="כל הסניפים"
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
      {/* Picked from the calendar, never typed (owner instruction, round 2a item 5,
          2026-09-29); an empty date still means every date, so each can be cleared. */}
      <DateField label="מתאריך" value={from} onChange={setFrom} placeholder="הכול" clearable />
      <DateField label="עד תאריך" value={to} onChange={setTo} placeholder="הכול" clearable />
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
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
