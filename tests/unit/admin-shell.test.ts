import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The shell on a phone.
 *
 * The sidebar was sixty units wide on every screen, which on a phone left
 * seventy pixels for the content. Below `md` the menu is now a native
 * `<details>`, closed as delivered, and the screen takes the full width.
 * With no client bundle to toggle anything, "closes after choosing a screen"
 * comes from where the menu lives: a `template.tsx`, which Next remounts on
 * every navigation, and never the layout, which it keeps.
 *
 * These are source checks, like `admin-proxy.test.ts`: the harness does not
 * render Next layouts, and the rules are about which file holds what.
 */

const SRC = new URL('../../apps/admin-web/src/', import.meta.url);
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, SRC)), 'utf8');

/** Every class attribute in a file, so a rule about utilities ignores the prose. */
const classNames = (source: string): string[] =>
  [...source.matchAll(/className="([^"]*)"/g)].map((match) => match[1]!);

const SHELLS = ['app/(app)', 'app/portal'] as const;
const SHELL_COMPONENTS = [
  'components/shell.tsx',
  'components/staff-nav.tsx',
  'components/portal-nav.tsx',
] as const;

describe('the phone menu', () => {
  it('is a <details> with no `open`, hidden from md up', () => {
    const shell = read('components/shell.tsx');
    expect(shell).toMatch(/<details className="[^"]*\bmd:hidden\b[^"]*">/);
    expect(shell).not.toMatch(/<details[^>]*\bopen\b/);
    expect(shell).toContain('תפריט');
  });

  for (const shell of SHELLS) {
    it(`${shell}: the whole frame lives in template.tsx, which remounts on navigation`, () => {
      // Since the design round (2026-09-28) the menu marks the active screen,
      // so the sidebar moved into the template with the phone menu: a layout
      // is kept across navigations and would freeze the mark on the first
      // screen. The layout keeps the redirects and nothing visual.
      expect(read(`${shell}/template.tsx`)).toContain('<MobileMenu');
      expect(read(`${shell}/template.tsx`)).toContain('<Shell');
      expect(read(`${shell}/layout.tsx`)).not.toContain('MobileMenu');
      expect(read(`${shell}/layout.tsx`)).not.toContain('<Shell');
    });

    it(`${shell}: has a loading skeleton, so the shell paints before the data`, () => {
      expect(read(`${shell}/loading.tsx`)).toContain('<LoadingState />');
    });
  }
});

describe('the sidebar', () => {
  it('is hidden below md, and the screen beside it may shrink to the phone', () => {
    const shell = read('components/shell.tsx');
    expect(shell).toMatch(/<nav className="hidden [^"]*\bmd:flex\b/);
    expect(shell).toMatch(/<main className="min-w-0 flex-1 p-4 md:p-8">/);
    expect(shell).toMatch(/flex-col md:flex-row/);
  });

  it('and the phone menu render the one list of links, with search and sign-out', () => {
    const staff = read('components/staff-nav.tsx');
    expect(staff).toContain('action="/search"');
    expect(staff).toContain('<SignOutForms />');
    expect(read('components/portal-nav.tsx')).toContain('<SignOutForms />');

    // Twice in the template: once in the sidebar, once in the phone menu.
    expect(
      [...read('app/(app)/template.tsx').matchAll(/<StaffNavLinks/g)].length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      [...read('app/portal/template.tsx').matchAll(/<PortalNavLinks/g)].length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('uses logical spacing only, never left or right', () => {
    for (const file of SHELL_COMPONENTS) {
      for (const value of classNames(read(file))) {
        expect(value, file).not.toMatch(/(^|\s)(ml|mr|pl|pr|left|right|border-l|border-r)-/);
        expect(value, file).not.toMatch(/(^|\s)text-(left|right)(\s|$)/);
      }
    }
  });
});

describe('the two work lists', () => {
  /*
   * Round 2c: the boards became nested business ← site groups of compact rows
   * (groupRowsBySite + GroupHeading, principle 9) — one rendering whose rows
   * wrap, so it fits a phone and a desk alike and the double
   * ResponsiveList/StackedList rendering left these two pages. The rule the
   * pages must keep is the one this suite always proved: usable at phone
   * width, with nothing that only works wide.
   */
  for (const page of ['app/(app)/scheduling/page.tsx', 'app/(app)/tickets/page.tsx']) {
    it(`${page}: grouped compact rows that wrap on a phone`, () => {
      const source = read(page);
      expect(source).toContain('groupRowsBySite');
      expect(source).toContain('<GroupHeading');
      expect(source).toMatch(/flex flex-wrap/);
      expect(source).not.toContain('<ResponsiveList');
    });
  }

  it('choose one rendering by CSS, not by anything in the browser', () => {
    const ui = read('components/ui.tsx');
    expect(ui).toMatch(/<div className="md:hidden">\{stacked\}<\/div>/);
    expect(ui).toMatch(/<div className="hidden md:block">\{table\}<\/div>/);
  });
});
