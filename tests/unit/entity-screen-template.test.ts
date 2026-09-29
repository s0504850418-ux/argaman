import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The entity-screen template's invariants (owner instruction, round 2b items
 * 10א/10ב/10ח), held over the five owner entity screens the round
 * restructured.
 *
 * Three things must stay true after this round, and each has failed before:
 * a form creeping back into the body as an always-open card, an action row
 * offered without the one sentence that says what it costs, and the system's
 * Alert.alert instead of the app's own windows.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const SCREENS = [
  'apps/mobile-app/app/staff/tickets/[id].tsx',
  'apps/mobile-app/app/staff/visits/[id].tsx',
  'apps/mobile-app/app/staff/customers/[siteId].tsx',
  'apps/mobile-app/app/staff/customers/c/[customerId].tsx',
  'apps/mobile-app/app/staff/employees/index.tsx',
] as const;

const source = (screen: string) => readFileSync(join(repoRoot, screen), 'utf8');

/** Every `<ActionRow …/>` opening tag in the file, whole. */
function actionRowTags(text: string): string[] {
  const tags: string[] = [];
  let from = 0;
  for (;;) {
    const start = text.indexOf('<ActionRow', from);
    if (start === -1) return tags;
    const end = text.indexOf('/>', start);
    if (end === -1) throw new Error('an <ActionRow that never closes');
    tags.push(text.slice(start, end + 2));
    from = end + 2;
  }
}

describe('no always-open form card in the body', () => {
  it('keeps the five screens free of <FormCard, but for the invite flow', () => {
    for (const screen of SCREENS) {
      const count = source(screen).split('<FormCard').length - 1;
      // The one form card left standing is "הוספת עובד חדש" — the invite
      // card, revealed by its own toggle and kept mounted through the
      // one-time password display (round 2b item 6). Everything else opens
      // from a row into a sheet.
      const allowed = screen.endsWith('employees/index.tsx') ? 1 : 0;
      expect(count, screen).toBe(allowed);
    }
  });

  it('keeps the assignment form off the ticket screen (item 10ב): it lives on the visit', () => {
    const ticket = source(SCREENS[0]);
    expect(ticket).not.toContain('שיבוץ טכנאים לביקור');
    expect(ticket).not.toContain('assignVisit');
    const visit = source(SCREENS[1]);
    expect(visit).toContain('assignVisit');
    expect(visit).toContain('בחירת טכנאים לביקור');
  });
});

describe('every action row explains itself', () => {
  it('carries a non-empty explanation sentence on all five screens', () => {
    let total = 0;
    for (const screen of SCREENS) {
      for (const tag of actionRowTags(source(screen))) {
        total += 1;
        expect(tag, `${screen}\n${tag}`).toMatch(/explanation="[^"]+"/);
      }
    }
    // A floor, so a renamed component cannot quietly empty the scan.
    expect(total).toBeGreaterThanOrEqual(10);
  });
});

describe('the primitives themselves', () => {
  const primitive = source('packages/mobile-core/src/entity-ui.tsx');

  it('put the sheet in a Modal behind a keyboard-avoiding view', () => {
    expect(primitive).toContain('<Modal visible={visible} transparent');
    expect(primitive).toContain('<KeyboardAvoidingView');
  });

  it('take both sheet button labels and default neither — never a generic confirmation', () => {
    expect(primitive).not.toMatch(/submitLabel\s*=[^>]/);
    expect(primitive).not.toMatch(/cancelLabel\s*=[^>]/);
    expect(primitive).not.toContain("'אישור'");
    expect(primitive).not.toContain("'עדכון'");
  });

  it('require the action-row explanation and clamp every list-row line', () => {
    expect(primitive).toMatch(/explanation: string;/);
    expect(primitive).toMatch(/numberOfLines=\{1\}/);
    expect(primitive).toMatch(/numberOfLines=\{contextLines\}/);
  });
});

/**
 * The owner's home (round 2b items 2 and 10ג, DECISIONS.md §28 as amended
 * 2026-09-29): one open scroll, nothing collapsed. The LayerCard pattern —
 * a `useState(false)` lid with a chevron over hidden children — was the
 * screen's whole layout for a day and may not creep back; the four large
 * numbers each carry their full name, never a bare figure; and the empty
 * state of "דורש טיפול" is the owner's sentence, verbatim.
 */
describe("the owner's home is one open scroll", () => {
  const home = () => source('apps/mobile-app/app/staff/index.tsx');

  it('holds no collapsed-by-default card', () => {
    const text = home();
    expect(text).not.toContain('LayerCard');
    expect(text).not.toContain('useState(false)');
    expect(text).not.toContain('ChevronDown');
    expect(text).not.toContain('ChevronUp');
    expect(text).not.toMatch(/accessibilityState=\{\{\s*expanded/);
  });

  it('gives each of the four numbers its full name', () => {
    const text = home();
    for (const name of [
      'ביקורים בוצעו היום',
      'חובות פתוחים · מצטבר',
      'קריאות חירום פתוחות',
      'טכנאים בשטח עכשיו',
    ]) {
      expect(text).toContain(name);
    }
  });

  it('splits "דורש טיפול" by whose move a row waits on, through the shared labels', () => {
    expect(home()).toContain('ATTENTION_AUDIENCE_LABELS');
  });

  it("keeps the empty state's sentence verbatim", () => {
    expect(home()).toContain('אין כרגע קריאות חירום ללא מענה או ביקורים ללא טכנאי');
  });
});

describe("the system's Alert.alert", () => {
  it('appears in none of the five: confirmations are ConfirmDialog or a BottomSheet', () => {
    for (const screen of SCREENS) {
      const text = source(screen);
      // The call, not the phrase: a comment may still say "never Alert.alert".
      expect(text, screen).not.toMatch(/Alert\.alert\(/);
      const imported = /import\s*\{([^}]*)\}\s*from 'react-native'/.exec(text)?.[1] ?? '';
      expect(
        imported.split(',').map((name) => name.trim()),
        screen,
      ).not.toContain('Alert');
    }
  });
});
