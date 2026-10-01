import { useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CircleCheck, MapPin } from 'lucide-react-native';

import { createTicket, getVisit } from '@argaman/api-client';
import type { MaintenanceDueEntry } from '@argaman/api-client';
import { businessDate, evaluateVisitTransition } from '@argaman/business-rules';
import { OWNER_CONTACT_LABEL, contactToShow } from '@argaman/client-core';
import { recordKey, visitFromDays, withQueuedVisit } from '@argaman/offline-core';
import type { QueuedChange } from '@argaman/offline-core';
import type { IsoDate } from '@argaman/shared-types';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  CollapsedRow,
  ConfirmDialog,
  ErrorPanel,
  FactsCard,
  Field,
  Loading,
  Note,
  SavedFlash,
  displayMessage,
  errorReference,
  formatInstant,
  formatInstantTime,
  formatLocalTime,
  formatMinutes,
  maintenanceRowEntityId,
  newClientChangeId,
  useSavedFlash,
  useSession,
} from '@argaman/mobile-core';
import { FinishOpenItems } from '@/components/finish-visit';
import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock } from '@/components/catalog-work';
import { SyncBanner } from '@/components/sync-banner';
import { VisitChecklists } from '@/components/visit-checklists';
import { useFieldRead } from '@/lib/field-read';
import { openNavigation } from '@/lib/maps';
import { useOffline } from '@/lib/offline';

import {
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  hebrewCount,
  labelFor,
} from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * The full visit screen, rebuilt to the entity template (round 2c part ד):
 * the site and its status, one card of facts with the "ניווט" row, the two
 * work sections in the approved empty-circle→green-check row pattern —
 * "תיקונים" (the visit's items, plus what the technician added in the field)
 * and "תחזוקה מונעת" (the maintenance-check sections, display separation
 * only) — then the nav rows, the same order for every role.
 *
 * Everything that worked offline keeps working offline: the read is the
 * server with a signal and the phone's kept copy without one, every status
 * change rides the queue, and only what must reach a person now — adding an
 * item, an overage, a surcharge — requires a network and says so.
 *
 * Finishing never dead-ends (part ד.4): with every item marked it is the
 * one-question dialog; with items unmarked it opens the screen that asks
 * "למה לא הושלם?" per item and closes them as 'לא הושלם' before the finish.
 *
 * Starting ahead of the scheduled day (part ד.5) is allowed and merely
 * confirmed: "הביקור מתוכנן ל-06/10. להתחיל עכשיו?". No transition changed.
 */

/** The server's own reading of "terminal" (repositories.ts, all_tickets_terminal). */
const TERMINAL_TICKET = new Set<TicketStatus>(['done', 'incomplete', 'cancelled']);

/** Adding an item opens a ticket at the office immediately, so it needs a network. */
const ADD_ITEM_NEEDS_NETWORK =
  'הוספת פריט דורשת רשת — התקלה נפתחת במשרד מיד. כשתחזור הרשת אפשר יהיה להוסיף.';

const WEEKDAY_LETTERS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'] as const;

/** "06/10" from an ISO date. */
function shortDate(iso: string): string {
  const parts = iso.split('-');
  return `${parts[2] ?? ''}/${parts[1] ?? ''}`;
}

/** "2 יח׳ · מועד 15/07" — the row's ask, and the cycle it answers for. */
function dueSub(entry: MaintenanceDueEntry): string {
  const quantity = entry.quantity > 1 ? `${String(entry.quantity)} יח׳ · ` : '';
  return `${quantity}מועד ${shortDate(entry.due_date)}`;
}

/** "יום ג׳ 06/10" from an ISO date, on the date's own calendar day. */
function shortVisitDate(iso: string): string {
  const weekday = WEEKDAY_LETTERS[new Date(`${iso}T00:00:00Z`).getUTCDay()] ?? '';
  return `יום ${weekday} ${shortDate(iso)}`;
}

export default function VisitScreen() {
  const { api, actor } = useSession();
  const { engine, syncNow, refresh, changes, online } = useOffline();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const visitId = params.id;

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReference, setActionReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmingEarly, setConfirmingEarly] = useState(false);
  // An "other" plan row being marked done — the one-question dialog's subject.
  const [markingRow, setMarkingRow] = useState<MaintenanceDueEntry | null>(null);
  const [finishingOpen, setFinishingOpen] = useState(false);
  const [checklistsOpen, setChecklistsOpen] = useState(false);
  // "+ הוספת פריט" (part ד): the sheet's fields and its one change id.
  const [adding, setAdding] = useState(false);
  const [itemTitle, setItemTitle] = useState('');
  const [itemDescription, setItemDescription] = useState('');
  const [addChangeId, setAddChangeId] = useState(() => newClientChangeId());
  const [addError, setAddError] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  // "נשמר ✓" (round 2b item 3א): only after a round-trip that reached the server.
  const saved = useSavedFlash();

  const state = useFieldRead(
    recordKey.visit(visitId),
    () => getVisit(api, visitId),
    (store_) => visitFromDays(store_, visitId),
  );

  const queuedForVisit = useMemo(
    () =>
      changes
        .filter((change) => change.entity === 'checklist')
        .filter((change) => change.entityId.startsWith(`${visitId}/`))
        .sort((a, b) => a.sequence - b.sequence),
    [changes, visitId],
  );

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'הביקור לא נמצא.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const visit = withQueuedVisit(state.data.data, changes);
  const fromPhone = state.data.source !== 'server';
  const today = businessDate(new Date());
  const notToday = visit.scheduled_date !== today;

  /** Queued like every other change, so one path covers both connectivities. */
  const move = (status: 'in_progress' | 'completed') => {
    if (busy || engine === null) return;
    setBusy(true);
    setActionError(null);
    setActionReference(null);

    void (async () => {
      try {
        await engine.queueChange({
          entity: 'visit',
          entityId: visit.id,
          operation: { kind: 'visit_status', status },
          localBaseVersion: visit.version,
          clientChangeId: newClientChangeId(),
        });

        const report = await syncNow();
        if (report !== null && report.conflicted + report.rejected > 0) {
          setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else if (report !== null && report.applied + report.alreadyApplied > 0) {
          // The change is on the server: say so beside the button that sent it.
          saved.flash();
        }

        await refresh();
        state.reload();
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
        setActionReference(errorReference(thrown));
      } finally {
        setBusy(false);
      }
    })();
  };

  const transitionActor =
    actor?.actor_type === 'employee'
      ? {
          kind: 'employee' as const,
          role: actor.role,
          // Reaching this screen at all required an assignment, or a role with
          // full visit scope; either way the server has already agreed.
          isAssignedToRecord: true,
        }
      : null;

  const canMoveTo = (status: 'in_progress' | 'completed'): boolean => {
    if (transitionActor === null) return false;
    return evaluateVisitTransition({
      from: visit.status,
      to: status,
      actor: transitionActor,
      scheduledDate: visit.scheduled_date as IsoDate,
      allTicketsTerminal: visit.all_tickets_terminal,
      now: new Date(),
    }).ok;
  };

  /** May this person finish once every item is marked? The gate the flow obeys. */
  const mayFinishWhenMarked =
    transitionActor !== null &&
    visit.status === 'in_progress' &&
    evaluateVisitTransition({
      from: 'in_progress',
      to: 'completed',
      actor: transitionActor,
      scheduledDate: visit.scheduled_date as IsoDate,
      allTicketsTerminal: true,
      now: new Date(),
    }).ok;

  const startVisit = () => {
    if (notToday) {
      setConfirmingEarly(true);
      return;
    }
    move('in_progress');
  };

  const pressFinish = () => {
    if (visit.all_tickets_terminal) {
      setConfirming(true);
      return;
    }
    setFinishingOpen(true);
  };

  // --- the facts line -------------------------------------------------------

  /** The unsent change that started the visit, for its local start time. */
  const queuedStart = changes.reduce<QueuedChange | null>((latest, change) => {
    if (change.entity !== 'visit' || change.entityId !== visit.id) return latest;
    if (change.status !== 'pending' && change.status !== 'syncing') return latest;
    if (change.operation.kind !== 'visit_status' || change.operation.status !== 'in_progress') {
      return latest;
    }
    return latest === null || change.sequence > latest.sequence ? change : latest;
  }, null);
  const startedIso = visit.actual_start_at ?? queuedStart?.clientTimestamp ?? null;

  // --- the two work sections ------------------------------------------------

  const openItems = visit.tickets.filter((ticket) => !TERMINAL_TICKET.has(ticket.status));
  const incompleteItems = visit.tickets.filter((ticket) => ticket.status === 'incomplete');
  const closedItems = visit.tickets.filter(
    (ticket) => ticket.status === 'done' || ticket.status === 'cancelled',
  );

  /** The closing note this phone queued for the item, for the הושלמו rows. */
  const queuedClosureNote = (ticketId: string): string | null => {
    const latest = changes.reduce<QueuedChange | null>((kept, change) => {
      if (change.entity !== 'ticket' || change.entityId !== ticketId) return kept;
      if (change.operation.kind !== 'ticket_status' || change.operation.status !== 'done') {
        return kept;
      }
      return kept === null || change.sequence > kept.sequence ? change : kept;
    }, null);
    return latest !== null && latest.operation.kind === 'ticket_status'
      ? latest.operation.note
      : null;
  };

  // --- תחזוקה מונעת (round 2d part 2): the plan's cycles on this visit ------

  const maintenanceDue = visit.maintenance_due ?? [];
  const maintenanceDone = visit.maintenance_done ?? [];
  /** Plan rows a mark on this phone completed, still waiting to be sent. */
  const queuedDoneRows = new Set(
    queuedForVisit
      .map((change) =>
        change.operation.kind === 'checklist_results' &&
        change.operation.completed &&
        change.operation.planRowId !== undefined
          ? change.operation.planRowId
          : null,
      )
      .filter((id): id is string => id !== null),
  );
  const dueOpen = maintenanceDue.filter((entry) => !queuedDoneRows.has(entry.plan_row_id));
  const duePending = maintenanceDue.filter((entry) => queuedDoneRows.has(entry.plan_row_id));

  /**
   * Marking an "אחר" plan row done (owner condition 2): no checklist opens and
   * none exists — the completion row is the record. Queued like every mark, so
   * it needs no signal; a foreign or future cycle is refused when it lands.
   */
  const markOtherRow = (entry: MaintenanceDueEntry) => {
    if (busy || engine === null) return;
    setBusy(true);
    setActionError(null);
    setActionReference(null);
    void (async () => {
      try {
        await engine.queueChange({
          entity: 'checklist',
          entityId: maintenanceRowEntityId(visit.id, entry.plan_row_id),
          operation: {
            kind: 'checklist_results',
            templateId: null,
            results: {},
            completed: true,
            planRowId: entry.plan_row_id,
            dueDate: entry.due_date,
          },
          localBaseVersion: 0,
          clientChangeId: newClientChangeId(),
        });
        const report = await syncNow();
        if (report !== null && report.conflicted + report.rejected > 0) {
          setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else if (report !== null && report.applied + report.alreadyApplied > 0) {
          saved.flash();
        }
        await refresh();
        state.reload();
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
        setActionReference(errorReference(thrown));
      } finally {
        setBusy(false);
      }
    })();
  };

  // --- "+ הוספת פריט" -------------------------------------------------------

  const submitNewItem = () => {
    const title = itemTitle.trim();
    const description = itemDescription.trim();
    if (addBusy || title === '' || description === '') return;
    setAddBusy(true);
    setAddError(null);
    createTicket(api, {
      site_id: visit.site_id,
      visit_id: visit.id,
      title,
      description,
      client_change_id: addChangeId,
    })
      .then(() => {
        setAdding(false);
        setItemTitle('');
        setItemDescription('');
        setAddChangeId(newClientChangeId());
        state.reload();
      })
      .catch((thrown: unknown) => {
        setAddError(displayMessage(thrown));
      })
      .finally(() => {
        setAddBusy(false);
      });
  };

  // The branch's own contact, or the business owner labelled so (finding 1).
  const contact = contactToShow(visit);
  const contactName = contact?.name ?? null;
  const contactPhone = contact?.phone ?? null;
  const contactIsOwner = contact?.isOwner ?? false;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SyncBanner />
      {fromPhone ? (
        <Note>
          {state.data.fetchedAt === null
            ? 'מוצג מהזיכרון של הטלפון.'
            : `מוצג מהזיכרון של הטלפון (נשמר ${formatInstant(state.data.fetchedAt)}).`}
        </Note>
      ) : null}

      {/* 1. What it is: the site, its state in words, one context line. */}
      <View style={styles.headerRow}>
        <Text style={styles.siteName}>{visit.site_name}</Text>
        <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
      </View>
      <Text style={styles.contextLine}>{visit.site_address}</Text>

      {/* 2. One card of facts: the day and hour, the allocation, the actual
          start — and the ניווט row. A visit not scheduled for today carries
          its date emphasised. */}
      <FactsCard>
        <Text style={styles.factsLine}>
          <Text style={notToday ? styles.dateEmphasis : null}>
            {shortVisitDate(visit.scheduled_date)}
          </Text>
          {` · ${formatLocalTime(visit.scheduled_start_time)} · ${formatMinutes(
            visit.planned_duration_minutes,
          )}`}
          {startedIso === null ? '' : ` · התחיל ${formatInstantTime(startedIso)}`}
          {visit.actual_end_at === null
            ? ''
            : ` · הסתיים ${formatInstantTime(visit.actual_end_at)}`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="ניווט"
          onPress={() => {
            void openNavigation(visit.site_address);
          }}
          style={styles.navRow}
        >
          <MapPin color={palette.blueDeep} size={18} />
          <Text style={styles.navRowText}>ניווט</Text>
        </Pressable>
        {contactName === null && contactPhone === null ? null : (
          <Text style={styles.contextLine}>
            {contactIsOwner ? `${OWNER_CONTACT_LABEL}: ` : 'איש קשר: '}
            {[contactName, contactPhone].filter((part) => part !== null).join(' · ')}
          </Text>
        )}
        {/* No add-contact action: the permission matrix gives a technician no
            sites/update, so the fact is stated rather than editable. */}
        {contactPhone === null ? <Text style={styles.contextLine}>אין טלפון איש קשר</Text> : null}
      </FactsCard>

      {actionError === null ? null : (
        <ErrorPanel message={actionError} reference={actionReference} />
      )}
      <SavedFlash visible={saved.visible} />

      {canMoveTo('in_progress') ? (
        <Button label={busy ? 'מעדכן…' : 'התחלת הביקור'} onPress={startVisit} disabled={busy} />
      ) : null}

      {/* 3. תיקונים: the visit's items and what the technician added, in the
          empty-circle→green-check pattern. An unmarked item is a row to open;
          a closed one folds into הושלמו with its documentation. */}
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {openItems.length === 0
          ? 'תיקונים'
          : `תיקונים · ${hebrewCount(openItems.length, 'פתוח אחד', 'פתוחים')}`}
      </Text>
      {visit.tickets.length === 0 ? (
        <Text style={styles.hint}>אין פריטי תיקון בביקור זה.</Text>
      ) : null}
      {openItems.map((ticket) => (
        <CheckRow
          key={ticket.id}
          label={ticket.title}
          done={false}
          sub={
            ticket.status === 'in_progress' ? labelFor(TICKET_STATUS_LABELS, ticket.status) : null
          }
          carried={ticket.carried_from_visit_id != null}
          onPress={() => router.push(`/field/tickets/${ticket.id}`)}
        />
      ))}
      {incompleteItems.map((ticket) => (
        <CheckRow
          key={ticket.id}
          label={ticket.title}
          done={false}
          tag={labelFor(TICKET_STATUS_LABELS, 'incomplete')}
          carried={ticket.carried_from_visit_id != null}
          onPress={() => router.push(`/field/tickets/${ticket.id}`)}
        />
      ))}
      {closedItems.length === 0 ? null : (
        <CollapsedRow title={`הושלמו (${String(closedItems.length)})`}>
          {closedItems.map((ticket) => {
            const note = queuedClosureNote(ticket.id);
            const documentation =
              ticket.status === 'cancelled'
                ? labelFor(TICKET_STATUS_LABELS, 'cancelled')
                : note !== null
                  ? `הערה: ${note}`
                  : ticket.has_after_photo
                    ? 'צולם תיעוד'
                    : 'תיעוד בפריט';
            return (
              <CheckRow
                key={ticket.id}
                label={ticket.title}
                done={ticket.status === 'done'}
                sub={documentation}
                carried={ticket.carried_from_visit_id != null}
                onPress={() => router.push(`/field/tickets/${ticket.id}`)}
              />
            );
          })}
        </CollapsedRow>
      )}
      {online ? (
        <ActionRow
          title="+ הוספת פריט"
          explanation="תקלה שמצאת בשטח · נפתחת על הביקור הזה"
          onPress={() => {
            setAddError(null);
            setAdding(true);
          }}
        />
      ) : (
        <Note>{ADD_ITEM_NEEDS_NETWORK}</Note>
      )}

      {/* 4. תחזוקה מונעת: what the site's plan asks for on this visit — a row
          per cycle that reached it (decision 5). A template row opens its
          checklist; an "אחר" row is marked with one confirming tap (owner
          condition 2: the completion row is the record). Both queue. */}
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {dueOpen.length === 0
          ? 'תחזוקה מונעת'
          : `תחזוקה מונעת · ${hebrewCount(dueOpen.length, 'בדיקה אחת', 'בדיקות')}`}
      </Text>
      {maintenanceDue.length === 0 && maintenanceDone.length === 0 ? (
        <Text style={styles.hint}>אין בדיקות תחזוקה שמועדן הגיע בביקור זה.</Text>
      ) : null}
      {dueOpen.map((entry) => (
        <CheckRow
          key={entry.plan_row_id}
          label={entry.equipment_label}
          done={false}
          {...(entry.overdue ? { tag: 'באיחור' } : {})}
          sub={dueSub(entry)}
          onPress={() => {
            if (entry.template_id !== null) {
              setChecklistsOpen(true);
            } else {
              setMarkingRow(entry);
            }
          }}
        />
      ))}
      {duePending.map((entry) => (
        <CheckRow
          key={entry.plan_row_id}
          label={entry.equipment_label}
          done
          sub="ממתין לשליחה"
          onPress={() => {
            if (entry.template_id !== null) setChecklistsOpen(true);
          }}
        />
      ))}
      {maintenanceDone.map((entry) => (
        <CheckRow
          key={entry.plan_row_id}
          label={entry.equipment_label}
          done
          {...(entry.found_defect ? { tag: 'נמצא ליקוי' } : {})}
          sub={entry.completed_by_name === null ? 'בוצע' : `בוצע · ${entry.completed_by_name}`}
          onPress={() => {
            if (entry.checklist_instance_id !== null) setChecklistsOpen(true);
          }}
        />
      ))}

      {/* 5. The ways deeper in, the same order for every role. */}
      <ActionRow
        title="בדיקות תחזוקה"
        explanation="פתיחת רשימות הבדיקה ומילוין, פריט אחר פריט"
        onPress={() => {
          setChecklistsOpen(true);
        }}
      />
      <ActionRow
        title="מה נכלל — מחירון אחזקה"
        explanation="מה כלול בכל תעריף, ומה נחשב תוספת"
        onPress={() => router.push('/field/catalog')}
      />
      <RaiseOverage source={{ kind: 'visit', id: visit.id }} isOwnWork entry="row" />
      {online ? (
        <SurchargesBlock kind="visit" sourceId={visit.id} isOwnWork />
      ) : (
        <Note>תוספת לעבודה דורשת רשת — הלקוח מתבקש לאשר מיד. כשתחזור הרשת היא תופיע כאן.</Note>
      )}

      {/* 6. Finishing. Never a dead end: with unmarked items the button opens
          the למה-לא-הושלם screen instead of refusing (part ד.4). */}
      {canMoveTo('completed') || mayFinishWhenMarked ? (
        <Button label={busy ? 'מעדכן…' : 'סיום הביקור'} onPress={pressFinish} disabled={busy} />
      ) : null}

      <ConfirmDialog
        visible={confirming}
        title="סיום הביקור"
        message="לסמן את הביקור כהושלם?"
        confirmLabel="סיום"
        onConfirm={() => {
          setConfirming(false);
          move('completed');
        }}
        onCancel={() => {
          setConfirming(false);
        }}
      />

      {/* Marking an "אחר" row: one question, no checklist (owner condition 2). */}
      <ConfirmDialog
        visible={markingRow !== null}
        title="סימון ביצוע"
        message={markingRow === null ? '' : `לסמן שבוצע: ${markingRow.equipment_label}?`}
        confirmLabel="בוצע"
        cancelLabel="חזרה"
        onConfirm={() => {
          if (markingRow !== null) markOtherRow(markingRow);
          setMarkingRow(null);
        }}
        onCancel={() => {
          setMarkingRow(null);
        }}
      />

      {/* Starting ahead of the scheduled day (part ד.5): confirmed, never blocked. */}
      <ConfirmDialog
        visible={confirmingEarly}
        title="התחלת הביקור"
        message={`הביקור מתוכנן ל-${shortDate(visit.scheduled_date)}. להתחיל עכשיו?`}
        confirmLabel="התחלת הביקור"
        cancelLabel="חזרה"
        onConfirm={() => {
          setConfirmingEarly(false);
          move('in_progress');
        }}
        onCancel={() => {
          setConfirmingEarly(false);
        }}
      />

      <FinishOpenItems
        visible={finishingOpen}
        visitId={visit.id}
        visitVersion={visit.version}
        items={openItems.map((ticket) => ({
          id: ticket.id,
          title: ticket.title,
          version: ticket.version,
        }))}
        onClose={() => {
          setFinishingOpen(false);
        }}
        onFinished={(report) => {
          setFinishingOpen(false);
          if (report !== null && report.conflicted + report.rejected > 0) {
            setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
          } else if (report !== null && report.applied + report.alreadyApplied > 0) {
            saved.flash();
          }
          state.reload();
        }}
      />

      {/* The checklists themselves, opened from their row: the same component,
          the same queue, item by item. */}
      <Modal
        visible={checklistsOpen}
        animationType="slide"
        onRequestClose={() => {
          setChecklistsOpen(false);
        }}
      >
        <ScrollView style={styles.modalRoot} contentContainerStyle={styles.modalContent}>
          <VisitChecklists visitId={visit.id} siteId={visit.site_id} planRows={maintenanceDue} />
          <Button
            label="חזרה לביקור"
            tone="secondary"
            onPress={() => {
              setChecklistsOpen(false);
            }}
          />
        </ScrollView>
      </Modal>

      {/* "+ הוספת פריט": network-required, deliberately not queued — the
          office sees a new item the moment it exists (the SOS precedent). */}
      <BottomSheet
        visible={adding}
        title="הוספת פריט"
        explanation="הפריט נפתח כתקלה על הביקור הזה ומופיע במשרד מיד; צילומים מוסיפים מתוך הפריט."
        submitLabel="פתיחת הפריט"
        cancelLabel="חזרה לביקור"
        busy={addBusy}
        submitDisabled={itemTitle.trim() === '' || itemDescription.trim() === ''}
        onSubmit={submitNewItem}
        onClose={() => {
          setAdding(false);
        }}
      >
        <Field
          label="מה מצאת"
          value={itemTitle}
          onChangeText={setItemTitle}
          editable={!addBusy}
          maxLength={200}
        />
        <Field
          label="פירוט"
          value={itemDescription}
          onChangeText={setItemDescription}
          multiline
          editable={!addBusy}
          maxLength={4000}
        />
        {addError === null ? null : <ErrorPanel message={addError} />}
      </BottomSheet>
    </ScrollView>
  );
}

/** One work row in the approved pattern: empty circle → green check. */
function CheckRow({
  label,
  done,
  sub,
  tag,
  carried = false,
  onPress,
}: {
  label: string;
  done: boolean;
  sub?: string | null;
  tag?: string;
  carried?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.checkRow, pressed ? styles.pressed : null]}
    >
      {done ? (
        <CircleCheck color={palette.successText} size={20} />
      ) : (
        <View style={styles.emptyCircle} />
      )}
      <Text numberOfLines={1} style={styles.checkRowLabel}>
        {label}
      </Text>
      {tag === undefined ? null : <Badge label={tag} />}
      {carried ? <Badge label="הועבר מביקור קודם" /> : null}
      {sub == null ? null : <Text style={styles.checkRowSub}>{sub}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  padded: { flex: 1, padding: 16 },
  headerRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  siteName: {
    flexShrink: 1,
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    textAlign: 'right',
  },
  contextLine: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  factsLine: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.ink,
    textAlign: 'right',
  },
  dateEmphasis: { fontFamily: nativeFonts.heading.extrabold, color: palette.blueDeep },
  navRow: {
    minHeight: 44,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
  },
  navRowText: { fontSize: T.body, fontFamily: nativeFonts.heading.bold, color: palette.blueDeep },
  sectionTitle: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
    marginTop: 4,
  },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  checkRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderBottomWidth: 1,
    borderBottomColor: palette.line,
  },
  pressed: { opacity: 0.7 },
  emptyCircle: {
    width: 18,
    height: 18,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: palette.sand,
  },
  checkRowLabel: { flex: 1, fontSize: T.body, color: palette.ink, textAlign: 'right' },
  checkRowSub: { fontSize: T.help, color: palette.muted, textAlign: 'left' },
  modalRoot: { flex: 1, backgroundColor: palette.base },
  modalContent: { padding: 16, gap: 10, paddingBottom: 32 },
});
