import { act, createElement, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import type { Pool, QueryResultRow } from 'pg';

import { createMemoryStore, recordKey } from '@argaman/offline-core';
import type { QueuedChange, QueuedPhoto, PendingSummary } from '@argaman/offline-core';
import { TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';
import { createOfflineHarness } from '../helpers/offline.ts';
import type { OfflineHarness } from '../helpers/offline.ts';
import {
  camera,
  phoneFiles,
  phoneStore,
  screen,
  secureItems,
  setConnectivity,
} from '../helpers/rn/native-stubs.ts';
import { emitAppState } from '../helpers/rn/react-native.ts';

/**
 * The owner's airplane-mode test, through the screens (round 2a item 0.ד,
 * 2026-09-29; reshaped for the day card that carries the whole flow, round 2b
 * items 1/4/10ד).
 *
 * The APK showed "לא ניתן להתחבר לשרת" on a visit opened with no signal. This
 * renders the real day (`field/index`), `field/visits/[id]` with its
 * checklists, `field/tickets/[id]` and `field/team` screens inside the real
 * `OfflineProvider`, with the real sync engine, the real API router and a
 * real PostgreSQL, and walks the owner's scenario: load with a network, lose
 * it (the connectivity listener reports none and every request fails), open
 * the day and the team, open the visit — then work the whole visit from the
 * day card: start it ("תחילת עבודה"), open its checklist there and mark two
 * items, open the ticket from the card and start it, photograph it from the
 * card's "תיעוד", close the ticket on its screen, finish from the card
 * ("סיום עבודה" through the summary dialog) and land on the branded
 * thank-you — then the network returns and everything reaches the server
 * exactly once.
 *
 * What stands in for the phone, and nothing else (tests/helpers/rn):
 *
 *   * React Native's host components are named elements carrying their props,
 *     rendered by react-test-renderer. A button is pressed by calling the
 *     `onPress` the screen gave it — the handler a finger reaches.
 *   * The connectivity listener, the camera, the phone's files and its
 *     encrypted store (memory standing in for SQLCipher, as in the rest of
 *     this suite) are stubs the test drives.
 *   * The session is the technician's, resolved by the real `GET /me`; its
 *     client is the offline harness's, whose `fetch` is the real router and
 *     fails, as a phone's does, while the network is off.
 */

const session = vi.hoisted((): { current: unknown } => ({ current: null }));

vi.mock('@argaman/mobile-core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSession: () => session.current,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * The app's own modules, loaded at run time through the offline project's
 * aliases (vitest.config.ts). A static import would pull them into this
 * package's type-check, which has neither the app's `@/` paths nor its React
 * Native type entry; the app's own `tsc` checks them.
 */
interface OfflineValue {
  online: boolean;
  summary: PendingSummary;
  changes: QueuedChange[];
  photos: QueuedPhoto[];
  ready: boolean;
}
interface AppModules {
  OfflineProvider: ComponentType<{ children?: ReactNode }>;
  useOffline: () => OfflineValue;
  DayScreen: ComponentType;
  VisitScreen: ComponentType;
  TicketScreen: ComponentType;
  TeamScreen: ComponentType;
  OFFLINE_BANNER_TEXT: string;
}
async function loadApp(): Promise<AppModules> {
  const load = (path: string) =>
    import(/* @vite-ignore */ path) as Promise<Record<string, unknown>>;
  const [offline, day, visit, ticket, team, banner] = await Promise.all([
    load('@/lib/offline'),
    load('../../apps/mobile-app/app/field/index.tsx'),
    load('../../apps/mobile-app/app/field/visits/[id].tsx'),
    load('../../apps/mobile-app/app/field/tickets/[id].tsx'),
    load('../../apps/mobile-app/app/field/team.tsx'),
    load('@/components/sync-banner'),
  ]);
  return {
    OfflineProvider: offline['OfflineProvider'] as AppModules['OfflineProvider'],
    useOffline: offline['useOffline'] as AppModules['useOffline'],
    DayScreen: day['default'] as ComponentType,
    VisitScreen: visit['default'] as ComponentType,
    TicketScreen: ticket['default'] as ComponentType,
    TeamScreen: team['default'] as ComponentType,
    OFFLINE_BANNER_TEXT: banner['OFFLINE_BANNER_TEXT'] as string,
  };
}

const CHECKLIST_ITEMS = [
  { key: 'filters', label: 'ניקוי מסננים' },
  { key: 'gas', label: 'בדיקת לחץ גז' },
  { key: 'drain', label: 'ניקוז' },
];
const TEMPLATE_NAME = 'תחזוקת מקרר';
const SITE_NAME = 'מאפיית הדגן';
const TICKET_TITLE = 'מקרר לא מקרר';
/** A JPEG's first bytes: what the camera "shot". */
const PHOTO = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

let pool: Pool;
let api: TestApi;
let app: AppModules;

let technician: { employeeId: string; authUserId: string };
let visitId: string;
let ticketId: string;
let harness: OfflineHarness;
let renderer: ReactTestRenderer | null = null;

/** Today on the technician's wall clock: the only day a visit may be started. */
function todayInIsrael(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  app = await loadApp();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  api.storage.objects.clear();
  phoneFiles.clear();
  secureItems.clear();
  phoneStore.current = createMemoryStore();
  screen.params = {};
  screen.pushed.length = 0;
  setConnectivity(true);

  const ownerAdmin = await createEmployee(pool, 'owner_admin');
  const officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });

  const customerId = await createCustomer(pool, 'מאפיית הדגן בע"מ');
  const siteId = await createSite(pool, customerId, SITE_NAME);
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: todayInIsrael() });
  await assignVisit(pool, visitId, technician.employeeId);
  ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByEmployeeId: officeStaff.employeeId,
    title: TICKET_TITLE,
  });
  const template = expectData<{ id: string }>(
    await api.post(
      '/checklist-templates',
      { name: TEMPLATE_NAME, items: CHECKLIST_ITEMS },
      { as: officeStaff.authUserId },
    ),
  );
  // The site's plan asks for this template on today's visit (round 2d
  // part 2, decision 5): the day card lists what the plan asks, so without
  // a due row it would list no checklist at all.
  expectData(
    await api.post(
      `/sites/${siteId}/maintenance-plan/rows`,
      {
        template_id: template.id,
        quantity: 1,
        frequency_months: 1,
        anchor_date: todayInIsrael(),
      },
      { as: officeStaff.authUserId },
    ),
  );

  harness = createOfflineHarness(api, { as: technician.authUserId, token: 'jwt' });
  const actor = expectData<Record<string, unknown>>(
    await api.get('/me', { as: technician.authUserId }),
  );

  // The photo's bytes go where Supabase Storage would put them, read from
  // the phone's file as the provider hands it over.
  const supabase = {
    storage: {
      from: (bucket: string) => ({
        uploadToSignedUrl: (path: string, _token: string, file: { bytes: () => Uint8Array }) => {
          api.storage.objects.set(`${bucket}/${path}`, file.bytes());
          return Promise.resolve({ data: { path }, error: null });
        },
      }),
    },
  };

  session.current = {
    status: 'signed_in',
    session: null,
    authUserId: technician.authUserId,
    actor,
    identitySource: 'server',
    actorError: null,
    api: harness.api,
    supabase,
    signIn: () => Promise.reject(new Error('already signed in')),
    requestPasswordReset: () => Promise.resolve(),
    signOut: () => Promise.resolve(),
    signOutEverywhere: () => Promise.resolve(),
  };
});

afterEach(async () => {
  if (renderer !== null) {
    const mounted = renderer;
    await act(async () => {
      mounted.unmount();
      await Promise.resolve();
    });
    renderer = null;
  }
});

// --- the phone, as the test drives it ---------------------------------------

type Route = { name: 'day' | 'team' } | { name: 'visit' | 'ticket'; id: string } | null;

const probe: { offline: OfflineValue | null; go: ((route: Route) => void) | null } = {
  offline: null,
  go: null,
};

/** What the provider publishes, read by the test between presses. */
function Probe() {
  probe.offline = app.useOffline();
  return null;
}

/** The screen on top of the stack; the provider stays mounted across it, as in the app. */
function Navigator() {
  const [route, setRoute] = useState<Route>(null);
  probe.go = setRoute;
  if (route === null) return null;
  screen.params = 'id' in route ? { id: route.id } : {};
  const Screen = {
    day: app.DayScreen,
    team: app.TeamScreen,
    visit: app.VisitScreen,
    ticket: app.TicketScreen,
  }[route.name];
  return createElement(Screen, { key: 'id' in route ? `${route.name}:${route.id}` : route.name });
}

async function mountPhone(): Promise<void> {
  await act(async () => {
    renderer = create(
      createElement(app.OfflineProvider, null, createElement(Probe), createElement(Navigator)),
    );
    await Promise.resolve();
  });
}

async function open(route: Route): Promise<void> {
  await act(async () => {
    probe.go?.(route);
    await Promise.resolve();
  });
}

/** A host element by its React Native name; the renderer's types know only DOM tags. */
function isHost(node: ReactTestInstance, name: string): boolean {
  return (node.type as unknown) === name;
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

function shown(): string {
  return renderer === null ? '' : textOf(renderer.root);
}

/** Waits for the phone to settle into a state, letting effects and requests run meanwhile. */
async function waitFor(what: string, check: () => boolean | Promise<boolean>, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let done = false;
    await act(async () => {
      done = await check();
      if (!done) await new Promise((resolve) => setTimeout(resolve, 25));
    });
    if (done) return;
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for: ${what}\n--- on screen ---\n${shown()}`);
    }
  }
}

/** The pressable elements whose text is exactly `label`, in screen order. */
function pressables(label: string): ReactTestInstance[] {
  if (renderer === null) return [];
  return renderer.root.findAll(
    (node) => isHost(node, 'Pressable') && textOf(node).trim() === label,
  );
}

/** Presses the `index`-th enabled element labelled `label`, as a finger would. */
async function press(label: string, index = 0): Promise<void> {
  const target = pressables(label).filter((node) => node.props['disabled'] !== true)[index];
  if (target === undefined) {
    throw new Error(`no enabled "${label}" (#${String(index)}) on screen:\n${shown()}`);
  }
  await act(async () => {
    (target.props['onPress'] as () => void)();
    await Promise.resolve();
  });
}

/**
 * Presses the first enabled pressable whose text contains `label` — a row
 * that carries more than its name (an ActionRow with its explanation, a
 * check row with its count).
 */
async function pressRow(label: string): Promise<void> {
  const target = renderer!.root
    .findAll((node) => isHost(node, 'Pressable') && textOf(node).includes(label))
    .find((node) => node.props['disabled'] !== true);
  if (target === undefined) {
    throw new Error(`no enabled row containing "${label}" on screen:\n${shown()}`);
  }
  await act(async () => {
    (target.props['onPress'] as () => void)();
    await Promise.resolve();
  });
}

function queued(): number {
  return (probe.offline?.changes.length ?? 0) + (probe.offline?.photos.length ?? 0);
}

async function loseSignal(): Promise<void> {
  await act(async () => {
    harness.setOnline(false);
    setConnectivity(false);
    await Promise.resolve();
  });
}

async function regainSignal(): Promise<void> {
  await act(async () => {
    harness.setOnline(true);
    setConnectivity(true);
    await Promise.resolve();
  });
}

// --- the server's record ----------------------------------------------------

async function one<T extends QueryResultRow>(sql: string, params: unknown[]): Promise<T> {
  const { rows } = await pool.query<T>(sql, params);
  return rows[0]!;
}

async function serverState() {
  const visit = await one<{ status: string }>(
    `select status::text as status from public.visits where id = $1`,
    [visitId],
  );
  const ticket = await one<{ status: string }>(
    `select status::text as status from public.tickets where id = $1`,
    [ticketId],
  );
  const history = (
    await pool.query<{ to_status: string }>(
      `select to_status::text as to_status from public.ticket_status_history
        where ticket_id = $1 order by changed_at, id`,
      [ticketId],
    )
  ).rows.map((row) => row.to_status);
  const visitMoves = (
    await pool.query<{ status: string }>(
      `select new_value->>'status' as status from public.audit_log
        where action = 'visit.status_changed' and entity_id = $1 order by created_at, id`,
      [visitId],
    )
  ).rows.map((row) => row.status);
  const attachments = (
    await pool.query<{ tag: string; upload_status: string }>(
      `select tag::text as tag, upload_status::text as upload_status
         from public.ticket_attachments where ticket_id = $1`,
      [ticketId],
    )
  ).rows;
  const checklists = (
    await pool.query<{ results: Record<string, { result: string }> }>(
      `select results from public.visit_checklist_instances where visit_id = $1`,
      [visitId],
    )
  ).rows;
  return {
    visit: visit.status,
    ticket: ticket.status,
    history,
    visitMoves,
    attachments,
    checklists,
  };
}

// --- the scenario -----------------------------------------------------------

describe('a visit worked on the phone with no signal (owner test, round 2a item 0.ד)', () => {
  it('opens every screen from the phone, queues every action, and syncs it all once the signal returns', async () => {
    await mountPhone();

    // 1. With a network: sign-in's first sync keeps the day and everything behind it.
    await waitFor('the first sync to keep the visit, its ticket and its checklists', async () => {
      const store = phoneStore.current;
      return (
        (await store.getRecord(recordKey.visit(visitId))) !== null &&
        (await store.getRecord(recordKey.ticket(ticketId))) !== null &&
        (await store.getRecord(recordKey.checklists(visitId))) !== null &&
        (await store.getRecord(recordKey.checklistTemplates())) !== null
      );
    });
    await open({ name: 'day' });
    await waitFor('the day from the server', () => shown().includes(SITE_NAME));
    await open({ name: 'visit', id: visitId });
    await waitFor('the visit from the server', () => shown().includes(SITE_NAME));
    expect(shown()).not.toContain('מוצג מהזיכרון של הטלפון');
    await open({ name: 'team' });
    await waitFor('the team from the server', () => shown().includes('טכנאי'));
    await open(null);

    // 2. The signal goes: the listener says so, and every request fails.
    await loseSignal();

    // 3. The day and the team open from the phone; what needs a live server says so.
    await open({ name: 'day' });
    await waitFor('the day from the phone', () => shown().includes(SITE_NAME));
    expect(shown()).toContain(app.OFFLINE_BANNER_TEXT);
    expect(shown()).toContain('קריאות חירום חיות ושיבוצים חדשים מתעדכנים רק כשיש רשת.');
    expect(shown()).not.toContain('לא ניתן להתחבר לשרת');
    await open({ name: 'team' });
    await waitFor('the team from the phone', () => shown().includes('טכנאי'));
    expect(shown()).toContain('מוצגת הרשימה השמורה בטלפון');

    // The visit opens from the phone, with the owner's banner and no server error.
    await open({ name: 'visit', id: visitId });
    await waitFor('the visit from the phone', () => shown().includes(SITE_NAME));
    expect(shown()).toContain(app.OFFLINE_BANNER_TEXT);
    expect(shown()).toContain('מוצג מהזיכרון של הטלפון');
    expect(shown()).not.toContain('לא ניתן להתחבר לשרת');
    expect(shown()).toContain(TICKET_TITLE);

    // 4. The day card carries the flow (round 2b item 1): the window with the
    // allocated route time, what the visit holds — its ticket and its
    // checklist items by name, from the lists the phone kept — and one big
    // start button. Started with no signal: queued, and shown as started.
    await open({ name: 'day' });
    await waitFor('the day card from the phone', () => shown().includes(SITE_NAME));
    expect(shown()).toContain('3 שעות במסלול');
    expect(shown()).toContain(TICKET_TITLE);
    await waitFor('the checklist names on the card', () =>
      CHECKLIST_ITEMS.every((item) => shown().includes(item.label)),
    );
    await press('תחילת עבודה');
    await waitFor(
      'the start to be queued and the card to flip to work',
      () =>
        // Round 2c part ד item 9: the time line reads "התחיל … · צפוי …".
        queued() === 1 && pressables('תחילת עבודה').length === 0 && shown().includes('צפוי'),
    );

    // 5. Two checklist items, marked on the card itself.
    await waitFor(
      'the checklist templates on the card',
      () => pressables(TEMPLATE_NAME).length === 1,
    );
    await press(TEMPLATE_NAME);
    await waitFor('the checklist to open on the card', () => pressables('תקין').length >= 3);
    await press('תקין', 0);
    await waitFor('the first item to be queued', () => queued() === 2);
    await press('תקין', 1);
    await waitFor('the second item to be queued', () => queued() === 3);
    expect(shown()).toContain('ממתין לשליחה');
    // Offline, nothing reached the server — so nothing may claim it did
    // (round 2b item 3א): the queued notices stand in for the acknowledgement.
    expect(shown()).not.toContain('נשמר ✓');

    // 6. The ticket, from the card's own list row.
    const ticketRow = renderer!.root.findAll(
      (node) => isHost(node, 'Pressable') && textOf(node).includes(TICKET_TITLE),
    )[0]!;
    await act(async () => {
      (ticketRow.props['onPress'] as () => void)();
      await Promise.resolve();
    });
    expect(screen.pushed.at(-1)).toBe(`/field/tickets/${ticketId}`);
    await open({ name: 'ticket', id: ticketId });
    await waitFor('the ticket from the phone', () => shown().includes(TICKET_TITLE));
    expect(shown()).toContain('מוצג מהזיכרון של הטלפון');

    await press('התחלת טיפול');
    await waitFor(
      'the ticket start to be queued',
      () => queued() === 4 && pressables('צילום תיעוד').length === 1,
    );
    expect(shown()).toContain('העדכון נשמר במכשיר ויישלח כשתהיה רשת.');
    expect(shown()).not.toContain('נשמר ✓');

    // 7. The photo, from the card's "תיעוד": one ticket on the visit, so the
    // button goes straight to the camera; kept on the phone, and enough to
    // close the ticket.
    await open({ name: 'day' });
    await waitFor('the card to offer תיעוד', () => pressables('תיעוד').length === 1);
    camera.nextUri = 'file:///cache/after-1.jpg';
    phoneFiles.set(camera.nextUri, PHOTO);
    await press('תיעוד');
    await waitFor(
      'the photo to be kept from the card',
      () => queued() === 5 && shown().includes('התמונה נשמרה.'),
    );

    await open({ name: 'ticket', id: ticketId });
    await waitFor('the ticket again', () => shown().includes(TICKET_TITLE));
    expect(shown()).toContain('צילום אחד שמור בטלפון ויישלח כשתהיה רשת.');
    // Round 2c part ד.7: two actions named for themselves. "הושלם" opens the
    // documentation sheet; the queued photo already counts, so "סגירת הפריט"
    // is enabled and queues the same close.
    await press('הושלם');
    await waitFor('the documentation sheet', () => pressables('סגירת הפריט').length === 1);
    await press('סגירת הפריט');
    await waitFor(
      'the close to be queued',
      () => queued() === 6 && pressables('הושלם').length === 0,
    );

    // 8. Back on the day: the ticket reads done on the card, so the work may
    // be finished from it — through the summary dialog, onto the branded
    // thank-you.
    await open({ name: 'day' });
    await waitFor('the card to offer finishing', () =>
      pressables('סיום עבודה').some((node) => node.props['disabled'] !== true),
    );
    await press('סיום עבודה');
    await waitFor('the finish summary dialog', () => pressables('סיום').length === 1);
    expect(shown()).toContain(`${TICKET_TITLE} — הושלמה`);
    expect(shown()).toContain('2 מתוך 3 נבדקו');
    await press('סיום');
    await waitFor(
      'the visit close to be queued and the thank-you shown',
      () => queued() === 7 && shown().includes('תודה! הביקור הושלם'),
    );
    expect(shown()).toContain('סיימת להיום');
    await press('חזרה ליום');
    await waitFor(
      'the day again, the visit under בוצעו',
      () => shown().includes('בוצעו') && shown().includes(SITE_NAME),
    );

    // Nothing was even tried while the listener said there was no signal, so
    // no backoff grew; and the server has not moved.
    for (const item of [...probe.offline!.changes, ...probe.offline!.photos]) {
      expect(item).toMatchObject({ status: 'pending', attempts: 0, nextAttemptAt: null });
    }
    expect(await serverState()).toMatchObject({ visit: 'scheduled', ticket: 'assigned_to_visit' });
    expect(probe.offline?.summary).toMatchObject({
      pendingChanges: 6,
      pendingPhotos: 1,
      failed: 0,
    });

    // 9. The signal returns: everything goes by itself, nobody presses anything.
    await regainSignal();
    await waitFor(
      'the queue to drain',
      () =>
        queued() === 0 &&
        probe.offline?.summary.pendingChanges === 0 &&
        probe.offline.summary.pendingPhotos === 0,
      40_000,
    );

    const synced = await serverState();
    expect(synced).toEqual({
      visit: 'completed',
      ticket: 'done',
      history: ['in_progress', 'done'],
      visitMoves: ['in_progress', 'completed'],
      attachments: [{ tag: 'after', upload_status: 'uploaded' }],
      checklists: [
        {
          results: {
            filters: expect.objectContaining({ result: 'pass' }) as unknown,
            gas: expect.objectContaining({ result: 'pass' }) as unknown,
          },
        },
      ],
    });
    expect(
      [...api.storage.objects.keys()].filter((key) =>
        key.startsWith(`${TICKET_ATTACHMENTS_BUCKET}/`),
      ),
    ).toHaveLength(1);
    expect(probe.offline?.summary).toEqual({
      pendingChanges: 0,
      pendingPhotos: 0,
      failed: 0,
      unacknowledgedConflicts: 0,
    });
    expect(await phoneStore.current.listConflicts()).toEqual([]);

    // 10. Zero duplicates: another sync — the app back in front — sends nothing twice.
    await act(async () => {
      emitAppState('active');
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitFor('the second sync to settle', () => queued() === 0);
    expect(await serverState()).toEqual(synced);

    // The screen is the server's again.
    await open({ name: 'visit', id: visitId });
    await waitFor(
      'the visit read from the server',
      () => shown().includes(SITE_NAME) && !shown().includes('מוצג מהזיכרון של הטלפון'),
    );
    expect(shown()).not.toContain(app.OFFLINE_BANNER_TEXT);
  });

  it('acknowledges an online save with "נשמר ✓" once the round-trip lands (round 2b item 3א)', async () => {
    await mountPhone();
    await waitFor('the first sync to keep the ticket', async () => {
      const store = phoneStore.current;
      return (
        (await store.getRecord(recordKey.ticket(ticketId))) !== null &&
        (await store.getRecord(recordKey.checklistTemplates())) !== null
      );
    });

    // A ticket started with a signal: the queue drains in the same breath,
    // and the screen says the save landed rather than that it is waiting.
    await open({ name: 'ticket', id: ticketId });
    await waitFor('the ticket from the server', () => shown().includes(TICKET_TITLE));
    await press('התחלת טיפול');
    await waitFor(
      'the start to reach the server and be acknowledged',
      () => queued() === 0 && shown().includes('נשמר ✓'),
    );
    expect(shown()).not.toContain('העדכון נשמר במכשיר ויישלח כשתהיה רשת.');
    expect((await serverState()).ticket).toBe('in_progress');

    // A checklist item marked with a signal: the acknowledgement sits on the
    // item's own row, and the pending suffix never appears. Since round 2c
    // part ד the checklists open from the visit screen's one "בדיקות תחזוקה"
    // row rather than sitting inline.
    await open({ name: 'visit', id: visitId });
    await waitFor('the visit from the server', () => shown().includes(SITE_NAME));
    await pressRow('בדיקות תחזוקה');
    // The plan opened the due template's card by itself (round 2d part 2,
    // decision 5): no picker chip to press — the items are already on screen.
    await waitFor('the checklist to open', () => pressables('תקין').length >= 3);
    await press('תקין', 0);
    await waitFor(
      'the mark to reach the server and be acknowledged',
      () => queued() === 0 && shown().includes('נשמר ✓'),
    );
    expect(shown()).not.toContain('ממתין לשליחה');
    expect((await serverState()).checklists).toHaveLength(1);
  });

  it('re-reads the day after an online start, so the card never falls back to the stale scheduled state (round 2c part ד.9)', async () => {
    await mountPhone();
    await waitFor('the first sync to keep the day', async () => {
      return (await phoneStore.current.getRecord(recordKey.visit(visitId))) !== null;
    });

    await open({ name: 'day' });
    await waitFor('the day from the server', () => shown().includes(SITE_NAME));

    // Online: the queued start drains in the same breath. Once it has, there
    // is nothing left to lay over the day payload — so the screen must
    // re-read the day, or the card falls back to 'scheduled' with a stale
    // version that a later finish conflicts on (VERSION_CONFLICT).
    await press('תחילת עבודה');
    await waitFor(
      'the card to show the post-start state from a fresh day read, with nothing queued',
      () =>
        queued() === 0 &&
        pressables('תחילת עבודה').length === 0 &&
        shown().includes('התחיל') &&
        shown().includes('צפוי'),
    );
    expect((await serverState()).visit).toBe('in_progress');

    // And the fresh read carried the fresh version: the finish that follows
    // lands cleanly rather than conflicting with the phone's own start.
    await waitFor('the ticket row on the card', () => shown().includes(TICKET_TITLE));
    await open({ name: 'ticket', id: ticketId });
    await waitFor('the ticket from the server', () => shown().includes(TICKET_TITLE));
    await press('התחלת טיפול');
    await waitFor('the ticket to start', () => queued() === 0 && shown().includes('בטיפול'));
    camera.nextUri = 'file:///cache/after-2.jpg';
    phoneFiles.set(camera.nextUri, PHOTO);
    await press('צילום תיעוד');
    await waitFor('the photo to land', () => queued() === 0 && shown().includes('התמונה נשמרה.'));
    await press('הושלם');
    await waitFor('the documentation sheet', () => pressables('סגירת הפריט').length === 1);
    await press('סגירת הפריט');
    await waitFor(
      'the close to land on the server',
      async () => queued() === 0 && (await serverState()).ticket === 'done',
    );

    await open({ name: 'day' });
    await waitFor('the card to offer finishing', () =>
      pressables('סיום עבודה').some((node) => node.props['disabled'] !== true),
    );
    await press('סיום עבודה');
    await waitFor('the finish summary dialog', () => pressables('סיום').length === 1);
    await press('סיום');
    await waitFor(
      'the finish to land on the server with no conflict',
      async () => queued() === 0 && (await serverState()).visit === 'completed',
    );
    expect(await phoneStore.current.listConflicts()).toEqual([]);
  });
});
