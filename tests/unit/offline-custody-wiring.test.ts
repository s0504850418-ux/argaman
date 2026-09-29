import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { discardConfirmation, unsentSignOutWarning } from '@argaman/offline-core';

import {
  describeOfflineItem,
  offlineItemHref,
} from '../../apps/admin-web/src/lib/offline-reconciliation.ts';

/**
 * QA finding M5, the parts that live in React Native and cannot run under Node:
 * that the app actually calls the custody rules the offline suite proves, and
 * never goes around them. Plus the office screen's reading of an item.
 *
 * The behaviour — sealing, explicit discard, hand-over to the office, no
 * cross-user leakage — is tests/offline/custody.test.ts, against the real API.
 */

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

describe('the offline provider', () => {
  const provider = source('apps/mobile-app/src/lib/offline.tsx');

  it('ends a session through disposeOnSessionEnd, and never wipes the store directly', () => {
    expect(provider).toContain('disposeOnSessionEnd(handle.store, { discardUnsent: discard })');
    expect(provider).not.toMatch(/\.clearAll\(\)/);
  });

  it('discards unsent work only when endSession was asked to, explicitly', () => {
    expect(provider).toContain('discardOnEnd.current = options.discardUnsent;');
    expect(provider.match(/discardOnEnd\.current = true/g)).toBeNull();
  });

  it('deletes a database file only after a wipe, never after a seal', () => {
    expect(provider).toMatch(
      /if \(disposal === 'wiped' && !handle\.degraded\) \{\s*try \{\s*const module = await import\('@\/lib\/sqlite-store'\);\s*await module\.removeOfflineDatabase/,
    );
  });

  it('hands other people’s work over only for a server-confirmed employee, online', () => {
    expect(provider).toContain(
      "if (status !== 'signed_in' || identitySource !== 'server' || authUserId === null) return;",
    );
    expect(provider).toContain("if (actor?.actor_type !== 'employee' || !online) return;");
    expect(provider).toContain('handOffOtherOwnersWork({');
    expect(provider).toContain('open: (owner) => module.openSealedStore(owner),');
  });
});

describe('the SQLite store', () => {
  const store = source('apps/mobile-app/src/lib/sqlite-store.ts');

  it('opens one database per person, and hands over only a real one', () => {
    expect(store).toContain('databaseName = offlineDatabaseName(ownerAuthUserId)');
    expect(store).toMatch(
      /export async function openSealedStore[\s\S]*?name: offlineDatabaseName\(ownerAuthUserId\)/,
    );
    const sealed = store.slice(store.indexOf('export async function openSealedStore'));
    expect(sealed.slice(0, sealed.indexOf('export async function openOfflineStore'))).not.toContain(
      'createMemoryStore',
    );
  });

  it('keeps unsent work when it clears the cache', () => {
    const clearCached = store.slice(
      store.indexOf('clearCachedData: async'),
      store.indexOf('clearAll: async'),
    );
    expect(clearCached).toContain('delete from days');
    expect(clearCached).not.toMatch(/delete from (outbound|photos)\b/);
    expect(clearCached).not.toContain('wipeOfflineData');
  });
});

describe('signing out from the sync screen', () => {
  const screen = source('apps/mobile-app/app/field/sync.tsx');

  it('tries to send first, then offers keep or discard, and asks twice before discarding', () => {
    // The steps are the app's own ConfirmDialogs since round 2b item 5; the
    // sequence and the custody rules (DECISIONS.md §23) are unchanged.
    expect(screen).toContain('if (online && unsent > 0) await syncNow()');
    expect(screen).toContain('decideSignOut(await unsentCount())');
    expect(screen).toContain('unsentSignOutWarning(signOutStep.unsent)');
    expect(screen).toContain('confirmLabel="יציאה ושמירה במכשיר"');
    expect(screen).toContain('discardConfirmation(signOutStep.unsent)');
    expect(screen.match(/discardUnsent: true/g)).toHaveLength(1);
    expect(screen).not.toMatch(/signOut\(\)|signOutEverywhere\(\)/);
  });

  it('says what keeping and discarding mean', () => {
    expect(unsentSignOutWarning(3)).toContain('יועברו למשרד');
    expect(unsentSignOutWarning(3)).toContain('יישלחו כשתתחברו שוב');
    expect(discardConfirmation(3)).toContain('לא יגיעו למשרד');
  });
});

describe('the office reconciliation screen', () => {
  it('says what each item was, and where to apply it', () => {
    const change = {
      item_kind: 'change' as const,
      entity: 'ticket',
      entity_id: 't-1',
      payload: {
        operation: { kind: 'ticket_status', status: 'incomplete', incomplete_reason: 'חסר חלק' },
      },
    };
    expect(describeOfflineItem(change)).toContain('חסר חלק');
    expect(offlineItemHref(change)).toBe('/tickets/t-1');

    const checklist = {
      item_kind: 'change' as const,
      entity: 'checklist',
      entity_id: 'v-9/template-2',
      payload: { operation: { kind: 'checklist_results', results: { a: {}, b: {} } } },
    };
    expect(describeOfflineItem(checklist)).toContain('2 פריטים');
    expect(offlineItemHref(checklist)).toBe('/scheduling/v-9');

    const photo = {
      item_kind: 'photo' as const,
      entity: 'ticket_attachment',
      entity_id: 't-2',
      payload: { ticketId: 't-2', tag: 'after' },
    };
    expect(describeOfflineItem(photo)).toContain('לא הועבר לשרת');
    expect(offlineItemHref(photo)).toBe('/tickets/t-2');
  });

  it('still renders a payload it does not understand', () => {
    const odd = { item_kind: 'change' as const, entity: 'future', entity_id: 'x', payload: {} };
    expect(describeOfflineItem(odd)).toContain('לא ניתן לפענח');
    expect(offlineItemHref(odd)).toBeNull();
  });
});
