import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { CircleCheck, MapPin, MessageCircle, Phone, TriangleAlert } from 'lucide-react-native';

import {
  getTechnicianDay,
  listChecklistTemplates,
  listSos,
  listVisitChecklists,
} from '@argaman/api-client';
import type {
  ChecklistInstance,
  ChecklistTemplate,
  SosSummary,
  TechnicianDay,
} from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, evaluateVisitTransition } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Badge,
  Button,
  Card,
  Chip,
  ConfirmDialog,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  SavedFlash,
  addMinutesToLocalTime,
  checklistEntityId,
  displayMessage,
  formatInstantTime,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  isOffline,
  mergeChecklistRows,
  newClientChangeId,
  openedTemplateIds,
  useAsync,
  useSavedFlash,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import type { ChipTone } from '@argaman/design-tokens';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { TicketStatus, VisitStatus } from '@argaman/shared-types';
import {
  OWNER_CONTACT_LABEL,
  contactToShow,
  minutesToArrivalTarget,
  sosFieldQueues,
} from '@argaman/client-core';
import { readThrough, recordKey, withQueuedDay } from '@argaman/offline-core';
import type { QueuedChange } from '@argaman/offline-core';

import { FinishOpenItems } from '@/components/finish-visit';
import { SyncBanner } from '@/components/sync-banner';
import { VisitChecklists } from '@/components/visit-checklists';
import { VisitSuccess } from '@/components/visit-success';
import { telephoneHref, whatsAppHref } from '@/lib/crm-helpers';
import { openNavigation } from '@/lib/maps';
import { useOffline } from '@/lib/offline';
import { capturePhoto, preparePhoto } from '@/lib/photos';

/**
 * The technician's work screen (round 2b items 1, 4 and 10ד, 2026-09-29): the
 * day's card carries the whole daily flow, because the technician does not
 * decide — the card hands them what was defined.
 *
 *   * Before the work starts the card shows the window and the allocated
 *     route time ("08:00–10:00 · שעתיים במסלול"), the branch's contact, what
 *     the visit holds — its tickets and its maintenance-checklist items, read
 *     offline-first from the phone's store — and one big "תחילת עבודה".
 *   * Once started (including a start queued with no signal) the card shows
 *     when the work began and when it should end, marks each finished item
 *     with a check, hosts the checklist itself, offers "תיעוד" (a photo onto
 *     the visit's ticket) and "סיום עבודה" behind the same all-tickets-terminal
 *     rule the server enforces. Running over the allocated time turns the time
 *     line gold, and clearly over — past OVERRUN_RED_RATIO — red.
 *   * Finishing shows a summary (each ticket's outcome, the checklist count),
 *     queues the same visit_status change the visit screen queues, and lands
 *     on a branded thank-you with the day's next visit.
 *
 * The crown above it slims down (item 10ד): no greeting, one pressable
 * progress line instead of two counters (item 4), the assigned emergencies as
 * their own section above the visits. The full visit screen stays for
 * details; the daily flow no longer needs it.
 *
 * One request per day (OFFLINE_SYNC_SPEC.md section 2): the server when it
 * answers, the phone's cache when it does not. The emergency strip is
 * live-only and simply absent with no signal — a stale emergency is worse
 * than none.
 */

type Tab = 'today' | 'tomorrow' | 'later';

const TABS: readonly Tab[] = ['today', 'tomorrow', 'later'];

const TAB_LABELS: Readonly<Record<Tab, string>> = {
  today: 'היום',
  tomorrow: 'מחר',
  later: 'בהמשך',
};

/** How many days "later" reaches, after tomorrow. */
const LATER_DAYS = 5;

const VISIT_CHIP_TONES: Readonly<Record<VisitStatus, ChipTone>> = {
  scheduled: 'planned',
  in_progress: 'inProgress',
  completed: 'done',
  cancelled: 'cancelled',
};

/** The server's own reading of "terminal" (repositories.ts, all_tickets_terminal). */
const TERMINAL_TICKET = new Set<TicketStatus>(['done', 'incomplete', 'cancelled']);

/**
 * When running over the allocated route time turns from a gold marking into a
 * red one: 25% past the allocation. Past the window is worth noticing (gold);
 * a quarter again over it is a day already slipping (red). The ratios are
 * against `planned_duration_minutes`, the same allocation the line prints.
 */
const OVERRUN_RED_RATIO = 1.25;

/** One section of the day the crown's numbers can put alone on screen (item 4). */
type Focus = 'remaining' | 'completed' | 'sos';

const FOCUS_TITLES: Readonly<Record<Focus, string>> = {
  remaining: 'נשארו להיום',
  completed: 'בוצעו',
  sos: 'SOS בטיפולך',
};

interface LoadedDays {
  days: { date: string; day: TechnicianDay }[];
  /** Days that could not be read with no signal and are not on the phone. */
  missing: number;
  /** The emergencies this person is working; empty with no signal. */
  mySos: SosSummary[];
}

/** What the day card lists for the visit: a ticket or one checklist item. */
interface CardItem {
  key: string;
  label: string;
  done: boolean;
  /** A checklist item whose recorded result is a defect (fail). */
  failed?: boolean;
  sub?: string | null;
  onPress?: () => void;
}

export default function DayViewScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const { store, engine, syncNow, refresh, changes, online } = useOffline();
  const router = useRouter();
  const profile = useUiProfile();

  const today = businessDate(new Date());
  const [tab, setTab] = useState<Tab>('today');
  const [focus, setFocus] = useState<Focus | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [confirmingFinish, setConfirmingFinish] = useState(false);
  // Items still unmarked when the finish was asked for (round 2c part ד.4).
  const [finishingOpen, setFinishingOpen] = useState(false);
  const [celebratedId, setCelebratedId] = useState<string | null>(null);
  const [docChooser, setDocChooser] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [docNotice, setDocNotice] = useState<string | null>(null);
  // "נשמר ✓" (round 2b item 3א): only after a round-trip that reached the server.
  const saved = useSavedFlash();

  const employeeId = actor?.id ?? null;

  /**
   * The server when it can be reached, the cache when it cannot.
   *
   * OFFLINE_SYNC_SPEC.md §1 requires the already-loaded day to be viewable with
   * zero connectivity — the addresses, the tickets, the notes. A technician
   * standing outside a locked kitchen needs the phone number, and an error
   * screen is not an acceptable answer when the answer is already on the
   * device.
   */
  const readDay = useCallback(
    async (date: string): Promise<TechnicianDay | null> => {
      if (employeeId === null) return null;
      // With no signal the kept day answers at once, rather than after a
      // request has waited out its failure (round 2a item 0, 2026-09-29).
      if (!online && store !== null) {
        const kept = await store.getDay(date);
        if (kept !== null) return kept.payload as TechnicianDay;
      }
      try {
        return await getTechnicianDay(api, employeeId, date);
      } catch (thrown: unknown) {
        if (!isOffline(thrown) || store === null) throw thrown;
        const cached = await store.getDay(date);
        if (cached === null) throw thrown;
        return cached.payload as TechnicianDay;
      }
    },
    [api, employeeId, store, online],
  );

  const load = useCallback(async (): Promise<LoadedDays> => {
    // The assigned emergencies ride along; with no signal they are simply
    // not shown, never stale.
    const sosPromise = listSos(api, { open_only: true, limit: 50 })
      .then((result) => sosFieldQueues(result.items, actor).mine)
      .catch(() => [] as SosSummary[]);

    if (tab !== 'later') {
      const date = tab === 'today' ? today : addDaysToIsoDate(today, 1);
      const day = await readDay(date);
      return {
        days: day === null ? [] : [{ date, day }],
        missing: 0,
        mySos: await sosPromise,
      };
    }

    const dates = Array.from({ length: LATER_DAYS }, (_, offset) =>
      addDaysToIsoDate(today, offset + 2),
    );
    const results = await Promise.allSettled(dates.map((date) => readDay(date)));
    const days: LoadedDays['days'] = [];
    let missing = 0;
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        if (result.value !== null) days.push({ date: dates[index]!, day: result.value });
      } else if (isOffline(result.reason)) {
        missing += 1;
      } else {
        throw result.reason;
      }
    });
    return { days, missing, mySos: await sosPromise };
  }, [api, actor, readDay, tab, today]);

  const state = useAsync(load, [load]);

  // What the phone did and has not sent yet, laid over the day: a visit
  // started in a basement reads "in progress" (round 2a item 0).
  const visits = (state.data?.days ?? []).flatMap((entry) =>
    withQueuedDay(entry.day, changes).visits.map((visit) => ({ date: entry.date, visit })),
  );

  const todayVisits = tab === 'today' ? visits.map((entry) => entry.visit) : [];
  const done = todayVisits.filter((visit) => visit.status === 'completed').length;
  const cancelled = todayVisits.filter((visit) => visit.status === 'cancelled').length;
  const planned = todayVisits.length - cancelled;
  const remaining = Math.max(planned - done, 0);
  const mySos = state.data?.mySos ?? [];

  /** The visit the day is at: in progress first, else the next scheduled. */
  const current =
    tab === 'today'
      ? (todayVisits.find((visit) => visit.status === 'in_progress') ??
        todayVisits.find((visit) => visit.status === 'scheduled') ??
        null)
      : null;
  const currentId = current?.id ?? null;

  /*
   * What the visit holds beyond its tickets: the maintenance checklists, read
   * offline-first exactly as the visit screen reads them (round 2b item 1) —
   * the server with a signal, the phone's kept copy without one, both kept by
   * every read and by the sync's prefetch.
   */
  const checklistLoad = useCallback(async (): Promise<
    readonly [ChecklistTemplate[], ChecklistInstance[]] | null
  > => {
    if (currentId === null) return null;
    const now = () => new Date();
    const [templates, instances] = await Promise.all([
      readThrough({
        store,
        key: recordKey.checklistTemplates(),
        online,
        fetch: () => listChecklistTemplates(api),
        now,
      }),
      readThrough({
        store,
        key: recordKey.checklists(currentId),
        online,
        fetch: () => listVisitChecklists(api, currentId),
        fromDays: () => Promise.resolve([] as ChecklistInstance[]),
        now,
      }),
    ]);
    return [templates.data, instances.data] as const;
  }, [api, currentId, store, online]);
  const checklistState = useAsync(checklistLoad, [checklistLoad]);

  if (actorError !== null) {
    return (
      <View
        style={{ flex: 1, padding: profile.space.screenPadding, backgroundColor: palette.base }}
      >
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  /**
   * The branch's contact person (owner instruction, round 2a item 7,
   * 2026-09-29): "התקשר" rings them when the site has a number, and a plain
   * line says there is none otherwise — never a button that does nothing.
   * Absent on a day cached before the server sent them, which reads as none.
   */
  // The branch's own contact, or - owner decision, finding 1 (2026-10-01) -
  // the BUSINESS OWNER as the fallback, labelled so, for the technician too.
  const contact = contactToShow(current);
  const contactName = contact?.name ?? null;
  const contactPhone = contact?.phone ?? null;
  const contactIsOwner = contact?.isOwner ?? false;
  const contactHref = telephoneHref(contactPhone);
  const contactWhatsApp = whatsAppHref(contactPhone);

  const rest = visits.filter(({ visit }) => visit.id !== current?.id);
  const upcoming = rest.filter(({ visit }) => visit.status !== 'completed');
  const completed = rest.filter(({ visit }) => visit.status === 'completed');

  // --- the card's list: what the visit holds, checked off as it is done ----

  const templates: ChecklistTemplate[] = checklistState.data?.[0] ?? [];
  const instances: ChecklistInstance[] = checklistState.data?.[1] ?? [];
  const checklistChanges =
    current === null
      ? []
      : changes
          .filter(
            (change) =>
              change.entity === 'checklist' && change.entityId.startsWith(`${current.id}/`),
          )
          .sort((a, b) => a.sequence - b.sequence);
  const templateById = new Map(templates.map((template) => [template.id, template]));
  const instanceByTemplate = new Map(instances.map((instance) => [instance.template_id, instance]));
  const openedIds =
    current === null
      ? []
      : openedTemplateIds({
          visitId: current.id,
          instanceTemplateIds: instances.map((instance) => instance.template_id),
          queuedEntityIds: checklistChanges.map((change) => change.entityId),
        });
  const openedSet = new Set(openedIds);

  // The plan's cycles on this visit (round 2d part 2): the card lists what
  // the site's plan asks for — no longer every active template (decision 5).
  const maintenanceDue = current?.maintenance_due ?? [];
  const maintenanceDone = current?.maintenance_done ?? [];
  /** Plan rows a mark on this phone completed, still waiting to be sent. */
  const queuedDoneRows = new Set(
    checklistChanges
      .map((change) =>
        change.operation.kind === 'checklist_results' &&
        change.operation.completed &&
        change.operation.planRowId !== undefined
          ? change.operation.planRowId
          : null,
      )
      .filter((id): id is string => id !== null),
  );
  const dueTemplateIds = [
    ...new Set(
      maintenanceDue.map((entry) => entry.template_id).filter((id): id is string => id !== null),
    ),
  ];
  const cardTemplateIds = [...openedIds, ...dueTemplateIds.filter((id) => !openedSet.has(id))];

  // Each checklist item by name, checked once any result is recorded — the
  // phone's unsent answers laid over the server's (mergeChecklistRows).
  const checklistItems: CardItem[] =
    current === null
      ? []
      : cardTemplateIds.flatMap((templateId) => {
          const template = templateById.get(templateId);
          const instance = instanceByTemplate.get(templateId);
          const items = instance?.items ?? template?.items ?? [];
          const queued = checklistChanges
            .filter((change) => change.entityId === checklistEntityId(current.id, templateId))
            .map((change) =>
              change.operation.kind === 'checklist_results' ? change.operation.results : {},
            );
          return mergeChecklistRows({
            items,
            serverResults: instance?.results ?? null,
            queued,
          }).map((row) => ({
            key: `${templateId}:${row.key}`,
            label: row.label,
            done: row.result !== null,
            failed: row.result === 'fail',
          }));
        });
  // An "אחר" row has no items to list: it is one card line, checked once its
  // completion exists — on the server, or still in this phone's queue. A done
  // template row already counts item by item above, so only the template-less
  // completions join here.
  const otherRowItems: CardItem[] = [
    ...maintenanceDue
      .filter((entry) => entry.template_id === null)
      .map((entry) => ({
        key: `mrow:${entry.plan_row_id}`,
        label: entry.equipment_label,
        done: queuedDoneRows.has(entry.plan_row_id),
      })),
    ...maintenanceDone
      .filter((entry) => entry.checklist_instance_id === null)
      .map((entry) => ({
        key: `mrow:${entry.plan_row_id}`,
        label: entry.equipment_label,
        done: true,
        failed: entry.found_defect,
      })),
  ];
  const maintenanceItems = [...checklistItems, ...otherRowItems];
  const checklistDone = maintenanceItems.filter((item) => item.done).length;
  const checklistFailed = maintenanceItems.filter((item) => item.failed === true).length;

  const ticketItems: CardItem[] =
    current === null
      ? []
      : current.tickets.map((ticket) => ({
          key: ticket.id,
          label: ticket.title,
          done: TERMINAL_TICKET.has(ticket.status),
          sub: labelFor(TICKET_STATUS_LABELS, ticket.status),
          onPress: () => router.push(`/field/tickets/${ticket.id}`),
        }));

  const allTicketsTerminal =
    current?.tickets.every((ticket) => TERMINAL_TICKET.has(ticket.status)) ?? false;

  // --- the card's clock: started when, expected to end when ----------------

  /** The unsent change that started the visit, for its local start time. */
  const queuedStart = changes.reduce<QueuedChange | null>((latest, change) => {
    if (current === null || change.entity !== 'visit' || change.entityId !== current.id) {
      return latest;
    }
    if (change.status !== 'pending' && change.status !== 'syncing') return latest;
    if (change.operation.kind !== 'visit_status' || change.operation.status !== 'in_progress') {
      return latest;
    }
    return latest === null || change.sequence > latest.sequence ? change : latest;
  }, null);

  const allocatedMinutes = current?.planned_duration_minutes ?? 0;
  // The server's stamp when it has one; the phone's queued time until then.
  const startedIso = current?.actual_start_at ?? queuedStart?.clientTimestamp ?? null;
  const startedMs = startedIso === null ? null : new Date(startedIso).getTime();
  const overrunRatio =
    current !== null &&
    current.status === 'in_progress' &&
    startedMs !== null &&
    allocatedMinutes > 0
      ? (Date.now() - startedMs) / 60000 / allocatedMinutes
      : 0;
  const timeLineColor =
    overrunRatio > OVERRUN_RED_RATIO
      ? palette.err
      : overrunRatio > 1
        ? palette.gold
        : palette.muted;

  // One line of times, and the overrun as a short tag on its own line — never
  // a dangling separator dot (round 2c part ד, item 9).
  const timeLine =
    current === null
      ? ''
      : current.status === 'in_progress'
        ? `התחיל ${formatInstantTime(startedIso)}${
            startedMs === null
              ? ''
              : ` · צפוי ${formatInstantTime(
                  new Date(startedMs + allocatedMinutes * 60_000).toISOString(),
                )}`
          }`
        : `${formatLocalTime(current.scheduled_start_time)}–${addMinutesToLocalTime(
            current.scheduled_start_time,
            allocatedMinutes,
          )} · ${formatMinutes(allocatedMinutes)} במסלול`;
  const overrun = current !== null && current.status === 'in_progress' && overrunRatio > 1;

  // --- the flow's moves, queued exactly as the visit screen queues them ----

  const startCurrent = () => {
    if (current === null || starting || engine === null || actor?.actor_type !== 'employee') return;
    const allowed = evaluateVisitTransition({
      from: current.status,
      to: 'in_progress',
      actor: { kind: 'employee', role: actor.role, isAssignedToRecord: true },
      scheduledDate: current.scheduled_date as IsoDate,
      allTicketsTerminal: false,
      now: new Date(),
    }).ok;
    if (!allowed) {
      router.push(`/field/visits/${current.id}`);
      return;
    }
    setStarting(true);
    setActionError(null);
    void (async () => {
      try {
        await engine.queueChange({
          entity: 'visit',
          entityId: current.id,
          operation: { kind: 'visit_status', status: 'in_progress' },
          localBaseVersion: current.version,
          clientChangeId: newClientChangeId(),
        });
        const report = await syncNow();
        await refresh();
        // The start is on the server: say so beside the card that sent it —
        // and re-read the day, because once the queued change drained there is
        // nothing left to lay over the stale payload, and the card would fall
        // back to 'scheduled' with a version a later finish conflicts on
        // (round 2c part ד.9).
        if (
          report !== null &&
          report.conflicted + report.rejected === 0 &&
          report.applied + report.alreadyApplied > 0
        ) {
          saved.flash();
          state.reload();
        }
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
      } finally {
        setStarting(false);
      }
    })();
  };

  const canFinish =
    current !== null &&
    actor?.actor_type === 'employee' &&
    evaluateVisitTransition({
      from: current.status,
      to: 'completed',
      actor: { kind: 'employee', role: actor.role, isAssignedToRecord: true },
      scheduledDate: current.scheduled_date as IsoDate,
      allTicketsTerminal,
      now: new Date(),
    }).ok;

  // May this person finish once every item is marked? With items unmarked the
  // button then opens the למה-לא-הושלם screen instead of dead-ending (ד.4).
  const canFinishWhenMarked =
    current !== null &&
    current.status === 'in_progress' &&
    actor?.actor_type === 'employee' &&
    evaluateVisitTransition({
      from: 'in_progress',
      to: 'completed',
      actor: { kind: 'employee', role: actor.role, isAssignedToRecord: true },
      scheduledDate: current.scheduled_date as IsoDate,
      allTicketsTerminal: true,
      now: new Date(),
    }).ok;

  const queueFinish = () => {
    if (current === null || finishing || engine === null) return;
    setFinishing(true);
    setActionError(null);
    void (async () => {
      try {
        await engine.queueChange({
          entity: 'visit',
          entityId: current.id,
          operation: { kind: 'visit_status', status: 'completed' },
          localBaseVersion: current.version,
          clientChangeId: newClientChangeId(),
        });
        const report = await syncNow();
        await refresh();
        if (report !== null && report.conflicted + report.rejected > 0) {
          setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else {
          if (report !== null && report.applied + report.alreadyApplied > 0) {
            saved.flash();
            // The finish drained: re-read the day so the card is the server's
            // record rather than a stale payload (round 2c part ד.9).
            state.reload();
          }
          setDocNotice(null);
          setFocus(null);
          setCelebratedId(current.id);
        }
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
      } finally {
        setFinishing(false);
      }
    })();
  };

  /**
   * "תיעוד" — the photo lives on a ticket (engine.queuePhoto), reusing the
   * ticket screen's capture path without leaving the day. One ticket goes
   * straight to the camera; more than one asks which first; a visit with no
   * tickets has nowhere to put a photo, so the button is not offered.
   */
  const takeDocPhoto = (ticketId: string) => {
    if (docBusy || engine === null) return;
    setDocChooser(false);
    setDocBusy(true);
    setActionError(null);
    setDocNotice(null);
    void (async () => {
      try {
        const captured = await capturePhoto();
        if (captured.kind === 'denied') {
          setActionError('אין הרשאה למצלמה. אפשרו גישה בהגדרות המכשיר.');
          return;
        }
        if (captured.kind === 'cancelled') return;
        const prepared = await preparePhoto(captured.uri);
        await engine.queuePhoto({
          ticketId,
          localUri: prepared.uri,
          sizeBytes: prepared.sizeBytes,
          mimeType: prepared.mimeType,
          tag: 'after',
          clientChangeId: newClientChangeId(),
        });
        const report = await syncNow();
        await refresh();
        setDocNotice('התמונה נשמרה.');
        // Only when the bytes actually left the phone in this round-trip.
        if (report !== null && report.photosUploaded > 0) saved.flash();
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
      } finally {
        setDocBusy(false);
      }
    })();
  };

  const pressDoc = () => {
    if (current === null || current.tickets.length === 0) return;
    const only = current.tickets.length === 1 ? current.tickets[0] : undefined;
    if (only !== undefined) {
      takeDocPhoto(only.id);
      return;
    }
    setDocChooser(true);
  };

  /** The reason an unsent "לא הושלמה" carried, for the finish summary. */
  const queuedIncompleteReason = (ticketId: string): string | null => {
    const latest = changes.reduce<QueuedChange | null>((kept, change) => {
      if (change.entity !== 'ticket' || change.entityId !== ticketId) return kept;
      if (change.status !== 'pending' && change.status !== 'syncing') return kept;
      if (change.operation.kind !== 'ticket_status') return kept;
      return kept === null || change.sequence > kept.sequence ? change : kept;
    }, null);
    return latest !== null && latest.operation.kind === 'ticket_status'
      ? latest.operation.incomplete_reason
      : null;
  };

  // The branded thank-you after the close (item 1): full screen, then back to
  // the day, where the visit now sits under "בוצעו".
  if (celebratedId !== null) {
    const next =
      todayVisits.find((visit) => visit.status === 'scheduled' && visit.id !== celebratedId) ??
      null;
    return (
      <VisitSuccess
        next={
          next === null
            ? null
            : { id: next.id, siteName: next.site_name, startTime: next.scheduled_start_time }
        }
        onNext={() => {
          setCelebratedId(null);
        }}
        onClose={() => {
          setCelebratedId(null);
        }}
      />
    );
  }

  const text = profile.text;
  const contactLine = {
    fontSize: text.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right' as const,
  };
  const hintLine = {
    fontSize: text.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right' as const,
    opacity: 0.9,
  };
  const noticeLine = {
    fontSize: text.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.successText,
    textAlign: 'right' as const,
  };
  const crownLineText = {
    fontSize: text.label,
    fontFamily: nativeFonts.heading.bold,
    color: palette.white,
    textAlign: 'right' as const,
  };
  const summaryLine = {
    fontSize: text.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.body,
    textAlign: 'right' as const,
  };

  const showSos = focus === null || focus === 'sos';
  const showCurrent = focus === null || focus === 'remaining';
  const showUpcoming = focus === null || focus === 'remaining';
  const showCompleted = focus === null || focus === 'completed';
  const toggleFocus = (next: Focus) => {
    setFocus((value) => (value === next ? null : next));
  };

  return (
    <View style={{ flex: 1, backgroundColor: palette.base }}>
      {/* The slimmed dark crown (item 10ד): the date, the SOS button, one
          pressable progress line — no greeting, no big logo (the header above
          already carries the small one). */}
      <View
        style={{
          backgroundColor: palette.bluePress,
          paddingHorizontal: profile.space.screenPadding,
          paddingBottom: 14,
          borderBottomStartRadius: radii.lg + 8,
          borderBottomEndRadius: radii.lg + 8,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: 'row-reverse',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.mist,
              textAlign: 'right',
            }}
          >
            {formatIsoDateLong(today)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="קריאת חירום"
            onPress={() => router.push('/field/sos')}
            style={{
              minHeight: 48,
              paddingHorizontal: 16,
              borderRadius: radii.md,
              backgroundColor: palette.white,
              flexDirection: 'row-reverse',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <TriangleAlert color={palette.err} size={18} />
            <Text
              style={{
                fontSize: text.label,
                fontFamily: nativeFonts.heading.extrabold,
                color: palette.err,
              }}
            >
              SOS
            </Text>
          </Pressable>
        </View>

        {tab === 'today' ? (
          <>
            {/* One progress line instead of two counters (item 10ד); each of
                its numbers puts that list alone on screen (item 4). */}
            <View
              style={{
                flexDirection: 'row-reverse',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="הצגת הביקורים שבוצעו היום"
                onPress={() => toggleFocus('completed')}
                style={{ paddingVertical: 8 }}
              >
                <Text style={crownLineText}>
                  {`${String(done)} מתוך ${String(planned)} הושלמו`}
                </Text>
              </Pressable>
              <Text style={crownLineText}>·</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="הצגת הביקורים שנשארו להיום"
                onPress={() => toggleFocus('remaining')}
                style={{ paddingVertical: 8 }}
              >
                <Text style={crownLineText}>{`נשארו ${String(remaining)}`}</Text>
              </Pressable>
            </View>
            <View
              style={{
                height: 6,
                borderRadius: radii.pill,
                backgroundColor: palette.blueDeep,
                overflow: 'hidden',
              }}
            >
              <View
                style={{
                  height: 6,
                  borderRadius: radii.pill,
                  backgroundColor: palette.gold,
                  width:
                    `${String(planned === 0 ? 0 : Math.round((done / planned) * 100))}%` as `${number}%`,
                }}
              />
            </View>
            {mySos.length === 0 ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="הצגת קריאות ה-SOS שבטיפולך"
                onPress={() => toggleFocus('sos')}
                style={{ paddingVertical: 8 }}
              >
                <Text style={{ ...crownLineText, color: palette.gold }}>
                  {`SOS בטיפולך: ${String(mySos.length)}`}
                </Text>
              </Pressable>
            )}
          </>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: profile.space.screenPadding,
          gap: 12,
          paddingBottom: 28,
        }}
      >
        <SyncBanner />

        <View style={{ flexDirection: 'row-reverse', gap: 8 }}>
          {TABS.map((value) => (
            <Chip
              key={value}
              label={TAB_LABELS[value]}
              active={value === tab}
              onPress={() => {
                setTab(value);
                setFocus(null);
              }}
            />
          ))}
        </View>

        {state.data !== null && state.data.missing > 0 ? (
          <Note>אין קליטה: מוצגים רק הימים שכבר שמורים בטלפון. השאר יופיעו כשתחזור הקליטה.</Note>
        ) : null}

        {state.loading ? (
          <Loading />
        ) : state.error !== null && isOffline(state.cause) ? (
          // A day never read with a signal: the phone's words, not the
          // server's (round 2a item 0).
          <Note>אין רשת, והיום הזה עוד לא נשמר בטלפון. הוא יישמר לבד כשתחזור הרשת.</Note>
        ) : state.error !== null ? (
          <ErrorPanel
            message={state.error}
            reference={state.errorReference}
            onRetry={state.reload}
          />
        ) : (
          <>
            {online ? null : (
              // A live emergency and a new assignment are the server's to
              // announce (OFFLINE_SYNC_SPEC.md §1); said, not failed.
              <Note>קריאות חירום חיות ושיבוצים חדשים מתעדכנים רק כשיש רשת.</Note>
            )}

            {focus === null ? null : (
              // One list alone on screen, and a clear way back (item 4).
              <View
                style={{
                  flexDirection: 'row-reverse',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <SectionLabel text={FOCUS_TITLES[focus]} />
                <Chip
                  label="הצגת כל היום"
                  active={false}
                  role="button"
                  onPress={() => {
                    setFocus(null);
                  }}
                />
              </View>
            )}

            {/* An assigned emergency outranks everything: its own section,
                above the visits, never mixed in (item 10ד). */}
            {showSos ? (
              <>
                {mySos.length > 0 && focus === null ? <SectionLabel text="SOS בטיפולך" /> : null}
                {mySos.map((sos) => (
                  <SosFirstCard
                    key={sos.id}
                    sos={sos}
                    onOpen={() => router.push(`/field/sos/${sos.id}`)}
                  />
                ))}
                {focus === 'sos' && mySos.length === 0 ? (
                  <Note>אין כרגע קריאות SOS בטיפולך.</Note>
                ) : null}
              </>
            ) : null}

            {actionError === null ? null : <ErrorPanel message={actionError} />}
            <SavedFlash visible={saved.visible} />

            {showCurrent && current !== null ? (
              <Card variant="accent" emphasis>
                <View
                  style={{
                    flexDirection: 'row-reverse',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <Badge
                    label={labelFor(VISIT_STATUS_LABELS, current.status)}
                    tone={VISIT_CHIP_TONES[current.status]}
                  />
                  <Text
                    style={{
                      flexShrink: 1,
                      fontSize: text.label,
                      fontFamily: nativeFonts.heading.bold,
                      color: palette.muted,
                      textAlign: 'left',
                    }}
                  >
                    {timeLine}
                  </Text>
                </View>
                {overrun ? (
                  <Text
                    style={{
                      alignSelf: 'flex-start',
                      fontSize: text.help,
                      fontFamily: nativeFonts.heading.bold,
                      color: timeLineColor,
                    }}
                  >
                    מעבר לזמן במסלול
                  </Text>
                ) : null}
                <Text
                  style={{
                    fontSize: text.cardTitle + 3,
                    fontFamily: nativeFonts.heading.extrabold,
                    color: palette.ink,
                    textAlign: 'right',
                  }}
                >
                  {current.site_name}
                </Text>
                <Text
                  style={{
                    fontSize: text.body,
                    fontFamily: nativeFonts.body.regular,
                    color: palette.muted,
                    textAlign: 'right',
                  }}
                >
                  {current.site_address}
                </Text>
                {contactName === null && contactPhone === null ? null : (
                  <Text style={contactLine}>
                    {contactIsOwner ? `${OWNER_CONTACT_LABEL}: ` : 'איש קשר: '}
                    {[contactName, contactPhone].filter((part) => part !== null).join(' · ')}
                  </Text>
                )}
                {contactPhone === null ? <Text style={contactLine}>אין טלפון איש קשר</Text> : null}

                {/* What the visit holds — its tickets and its checklist
                    items, checked off as they are done (item 1). */}
                {ticketItems.length === 0 && maintenanceItems.length === 0 ? null : (
                  <View style={{ gap: 4 }}>
                    <Text
                      style={{
                        fontSize: text.label,
                        fontFamily: nativeFonts.heading.bold,
                        color: palette.ink,
                        textAlign: 'right',
                      }}
                    >
                      מה בביקור
                    </Text>
                    {ticketItems.map((item) => (
                      <WorkItemRow key={item.key} item={item} />
                    ))}
                    {maintenanceItems.map((item) => (
                      <WorkItemRow key={item.key} item={item} />
                    ))}
                  </View>
                )}

                <View style={{ flexDirection: 'row-reverse', gap: 10 }}>
                  {/* Waze first, then the phone's chooser (round 2a item 6, 2026-09-29). */}
                  <ActionLink
                    label="ניווט"
                    icon={<MapPin color={palette.blueDeep} size={18} />}
                    onPress={() => {
                      void openNavigation(current.site_address);
                    }}
                  />
                  {/* The phone icon appears here and nowhere else (item 10ד). */}
                  {contactHref === null ? null : (
                    <ActionLink
                      label="התקשר"
                      accessibilityLabel={
                        contactName === null ? 'התקשר לאיש הקשר' : `התקשר ל${contactName}`
                      }
                      icon={<Phone color={palette.blueDeep} size={18} />}
                      onPress={() => {
                        void Linking.openURL(contactHref);
                      }}
                    />
                  )}
                  {contactWhatsApp === null ? null : (
                    <ActionLink
                      label="וואטסאפ"
                      accessibilityLabel={
                        contactName === null ? 'וואטסאפ לאיש הקשר' : `וואטסאפ ל${contactName}`
                      }
                      icon={<MessageCircle color={palette.blueDeep} size={18} />}
                      onPress={() => {
                        void Linking.openURL(contactWhatsApp);
                      }}
                    />
                  )}
                </View>

                {current.status === 'scheduled' ? (
                  <Button
                    label={starting ? 'מתחיל…' : 'תחילת עבודה'}
                    size="lg"
                    onPress={startCurrent}
                    disabled={starting}
                  />
                ) : (
                  <>
                    {/* The checklist itself, filled in on the card — the same
                        component the visit screen hosts. */}
                    <VisitChecklists visitId={current.id} siteId={current.site_id} />

                    {docChooser ? (
                      <View style={{ gap: 6 }}>
                        <Text style={hintLine}>לאיזו תקלה שייך התיעוד?</Text>
                        <View style={{ flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 }}>
                          {current.tickets.map((ticket) => (
                            <Chip
                              key={ticket.id}
                              label={ticket.title}
                              active={false}
                              role="button"
                              onPress={() => {
                                takeDocPhoto(ticket.id);
                              }}
                            />
                          ))}
                          <Chip
                            label="ביטול"
                            active={false}
                            role="button"
                            onPress={() => {
                              setDocChooser(false);
                            }}
                          />
                        </View>
                      </View>
                    ) : null}
                    {docNotice === null ? null : <Text style={noticeLine}>{docNotice}</Text>}

                    <View style={{ flexDirection: 'row-reverse', gap: 10 }}>
                      <View style={{ flex: 2 }}>
                        <Button
                          label={finishing ? 'מעדכן…' : 'סיום עבודה'}
                          size="lg"
                          onPress={() => {
                            // Every item marked: the one-question summary.
                            // Items unmarked: the למה-לא-הושלם screen (ד.4) —
                            // never a dead end.
                            if (allTicketsTerminal) setConfirmingFinish(true);
                            else setFinishingOpen(true);
                          }}
                          disabled={finishing || !(canFinish || canFinishWhenMarked)}
                        />
                      </View>
                      {current.tickets.length === 0 ? null : (
                        <View style={{ flex: 1 }}>
                          <Button
                            label={docBusy ? 'רגע…' : 'תיעוד'}
                            size="lg"
                            tone="secondary"
                            onPress={pressDoc}
                            disabled={docBusy}
                          />
                        </View>
                      )}
                    </View>
                    {allTicketsTerminal ? null : (
                      <Text style={hintLine}>
                        פריטים שלא סומנו יסומנו ׳לא הושלם׳ עם סיבה במסך הסיום.
                      </Text>
                    )}
                  </>
                )}

                <Pressable
                  accessibilityRole="link"
                  onPress={() => router.push(`/field/visits/${current.id}`)}
                  style={{
                    minHeight: profile.control.buttonSm,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text
                    style={{
                      fontSize: text.body,
                      fontFamily: nativeFonts.heading.bold,
                      color: palette.blueDeep,
                      textDecorationLine: 'underline',
                    }}
                  >
                    פרטי הביקור
                  </Text>
                </Pressable>
              </Card>
            ) : null}

            {focus === 'remaining' && current === null && upcoming.length === 0 ? (
              <Note>לא נשארו ביקורים להיום.</Note>
            ) : null}

            {visits.length === 0 && mySos.length === 0 && focus === null ? (
              <Empty
                label={
                  tab === 'later'
                    ? 'אין ביקורים משובצים בימים הקרובים.'
                    : tab === 'today'
                      ? 'לא שובצו לך ביקורים להיום.'
                      : 'אין ביקורים משובצים ליום זה.'
                }
              />
            ) : null}

            {showUpcoming ? (
              <>
                {upcoming.length > 0 ? <SectionLabel text="בהמשך היום" /> : null}
                {upcoming.map(({ date, visit }, index) => (
                  <View key={visit.id} style={{ gap: 6 }}>
                    {tab === 'later' && (index === 0 || upcoming[index - 1]!.date !== date) ? (
                      <Text
                        style={{
                          fontSize: text.label,
                          fontFamily: nativeFonts.heading.bold,
                          color: palette.ink,
                          textAlign: 'right',
                          marginTop: 6,
                        }}
                      >
                        {formatIsoDateLong(date)}
                      </Text>
                    ) : null}
                    <HourRow
                      visit={visit}
                      onPress={() => router.push(`/field/visits/${visit.id}`)}
                    />
                  </View>
                ))}
              </>
            ) : null}

            {showCompleted ? (
              <>
                {completed.length > 0 && focus !== 'completed' ? (
                  <SectionLabel text="בוצעו" />
                ) : null}
                {focus === 'completed' && completed.length === 0 ? (
                  <Note>עוד לא בוצעו ביקורים היום.</Note>
                ) : null}
                {completed.map(({ visit }) => (
                  <View key={visit.id} style={{ opacity: 0.55 }}>
                    <HourRow
                      visit={visit}
                      onPress={() => router.push(`/field/visits/${visit.id}`)}
                      check
                    />
                  </View>
                ))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      {/* The finish summary (item 1): each ticket's outcome, the checklist
          count, then the same queued close the visit screen makes. */}
      {current === null ? null : (
        <ConfirmDialog
          visible={confirmingFinish}
          title="סיום עבודה"
          message="לסמן את הביקור כהושלם?"
          confirmLabel="סיום"
          busy={finishing}
          onConfirm={() => {
            setConfirmingFinish(false);
            queueFinish();
          }}
          onCancel={() => {
            setConfirmingFinish(false);
          }}
        >
          <View style={{ gap: 4 }}>
            {current.tickets.map((ticket) => {
              const reason =
                ticket.status === 'incomplete' ? queuedIncompleteReason(ticket.id) : null;
              return (
                <Text key={ticket.id} style={summaryLine}>
                  {`${ticket.title} — ${labelFor(TICKET_STATUS_LABELS, ticket.status)}${
                    reason === null ? '' : ` (${reason})`
                  }`}
                </Text>
              );
            })}
            {maintenanceItems.length === 0 ? null : (
              <Text style={summaryLine}>
                {`בדיקות תחזוקה: ${String(checklistDone)} מתוך ${String(maintenanceItems.length)} נבדקו${
                  checklistFailed === 0
                    ? ''
                    : checklistFailed === 1
                      ? ' · נמצא ליקוי אחד'
                      : ` · נמצאו ${String(checklistFailed)} ליקויים`
                }`}
              </Text>
            )}
          </View>
        </ConfirmDialog>
      )}

      {/* Items still unmarked (round 2c part ד.4): one screen, a required
          reason per item, and the same queued finish at its end. */}
      {current === null ? null : (
        <FinishOpenItems
          visible={finishingOpen}
          visitId={current.id}
          visitVersion={current.version}
          items={current.tickets
            .filter((ticket) => !TERMINAL_TICKET.has(ticket.status))
            .map((ticket) => ({ id: ticket.id, title: ticket.title, version: ticket.version }))}
          onClose={() => {
            setFinishingOpen(false);
          }}
          onFinished={(report) => {
            setFinishingOpen(false);
            if (report !== null && report.conflicted + report.rejected > 0) {
              setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
              return;
            }
            if (report !== null && report.applied + report.alreadyApplied > 0) {
              saved.flash();
              state.reload();
            }
            setDocNotice(null);
            setFocus(null);
            setCelebratedId(current.id);
          }}
        />
      )}
    </View>
  );
}

/** One thing the visit holds: a ticket (pressable) or a checklist item. */
function WorkItemRow({ item }: { item: CardItem }) {
  const profile = useUiProfile();
  const body = (
    <>
      {item.done ? (
        <CircleCheck color={palette.successText} size={20} />
      ) : (
        <View
          style={{
            width: 18,
            height: 18,
            borderRadius: radii.pill,
            borderWidth: 1.5,
            borderColor: palette.sand,
          }}
        />
      )}
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          fontSize: profile.text.body,
          fontFamily: nativeFonts.body.regular,
          color: palette.ink,
          textAlign: 'right',
        }}
      >
        {item.label}
      </Text>
      {item.sub == null ? null : (
        <Text
          style={{
            fontSize: profile.text.help,
            fontFamily: nativeFonts.body.regular,
            color: palette.muted,
          }}
        >
          {item.sub}
        </Text>
      )}
    </>
  );
  if (item.onPress === undefined) {
    return (
      <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 8, minHeight: 28 }}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.label}
      onPress={item.onPress}
      style={{
        flexDirection: 'row-reverse',
        alignItems: 'center',
        gap: 8,
        minHeight: profile.control.buttonSm,
      }}
    >
      {body}
    </Pressable>
  );
}

/** An assigned emergency: first, with the red bar (TechDay.html). */
function SosFirstCard({ sos, onOpen }: { sos: SosSummary; onOpen: () => void }) {
  const profile = useUiProfile();
  const left = minutesToArrivalTarget(sos, new Date());
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onOpen}
      style={({ pressed }) => ({
        borderRadius: radii.lg,
        borderWidth: 1,
        borderColor: palette.line,
        borderTopWidth: 5,
        borderTopColor: palette.err,
        backgroundColor: palette.white,
        padding: profile.space.cardPadding,
        gap: 6,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Badge label={`SOS · ${sos.site_name}`} tone="sos" />
      <Text
        style={{
          fontSize: profile.text.cardTitle,
          fontFamily: nativeFonts.heading.extrabold,
          color: palette.ink,
          textAlign: 'right',
        }}
      >
        {sos.site_name}
      </Text>
      <Text
        style={{
          fontSize: profile.text.help,
          fontFamily: nativeFonts.body.regular,
          color: palette.errText,
          textAlign: 'right',
        }}
      >
        {sos.technician_arrived_at !== null
          ? 'הגעה נרשמה'
          : left >= 0
            ? `יעד הגעה בעוד ${String(left)} דקות`
            : `יעד ההגעה חלף לפני ${String(-left)} דקות`}
      </Text>
    </Pressable>
  );
}

function ActionLink({
  label,
  icon,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const profile = useUiProfile();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={{
        flex: 1,
        minHeight: profile.control.buttonMd,
        borderRadius: radii.md,
        borderWidth: 1.5,
        borderColor: palette.sand,
        backgroundColor: palette.white,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      {icon}
      <Text
        style={{
          fontSize: profile.text.body,
          fontFamily: nativeFonts.heading.bold,
          color: palette.blueDeep,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SectionLabel({ text: label }: { text: string }) {
  const profile = useUiProfile();
  return (
    <Text
      style={{
        fontSize: profile.text.cardTitle,
        fontFamily: nativeFonts.heading.bold,
        color: palette.ink,
        textAlign: 'right',
        marginTop: 4,
      }}
    >
      {label}
    </Text>
  );
}

/** One visit of the day: the hour on the right, the place, the status chip. */
function HourRow({
  visit,
  onPress,
  check = false,
}: {
  visit: TechnicianDay['visits'][number];
  onPress: () => void;
  check?: boolean;
}) {
  const profile = useUiProfile();
  const text = profile.text;
  return (
    <Card onPress={onPress}>
      <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 56, alignItems: 'center' }}>
          <Text
            style={{
              fontSize: text.cardTitle,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.ink,
            }}
          >
            {formatLocalTime(visit.scheduled_start_time)}
          </Text>
        </View>
        <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: palette.line }} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: text.body,
              fontFamily: nativeFonts.heading.bold,
              color: palette.ink,
              textAlign: 'right',
            }}
          >
            {visit.site_name}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.muted,
              textAlign: 'right',
            }}
          >
            {visit.site_address}
          </Text>
        </View>
        {check ? (
          <CircleCheck color={palette.successText} size={22} />
        ) : (
          <Badge
            label={labelFor(VISIT_STATUS_LABELS, visit.status)}
            tone={VISIT_CHIP_TONES[visit.status]}
          />
        )}
      </View>
    </Card>
  );
}
