import { describe, expect, it } from 'vitest';

import { DENSITY_PROFILES, densityProfiles, palette } from '@argaman/design-tokens';

import { entityUiStyles } from './entity-ui-styles.ts';

/**
 * The entity-screen primitives (round 2b item 10), held to their contract as
 * data — the styles module is free of React Native, like ui-styles.ts. The
 * source-level half of the contract (labels, clamping, the Modal) lives in
 * tests/unit/entity-screen-template.test.ts beside the screens it guards.
 */

describe('the bottom sheet', () => {
  for (const name of DENSITY_PROFILES) {
    const s = entityUiStyles(densityProfiles[name]).sheet;

    it(`${name}: is anchored to the bottom, rounded on top, with a grab handle and a dim backdrop`, () => {
      expect(s.root.justifyContent).toBe('flex-end');
      expect(s.card.borderTopLeftRadius).toBeGreaterThan(0);
      expect(s.card.borderTopRightRadius).toBeGreaterThan(0);
      expect(s.card.backgroundColor).toBe(palette.white);
      expect(s.handle.borderRadius).toBeGreaterThan(s.handle.height);
      expect(s.backdrop.opacity).toBeGreaterThan(0);
      expect(s.backdrop.opacity).toBeLessThan(1);
    });
  }
});

describe('the action row', () => {
  for (const name of DENSITY_PROFILES) {
    const s = entityUiStyles(densityProfiles[name]).actionRow;

    it(`${name}: is at least 52px tall and turns red on the error tint for danger`, () => {
      expect(s.row.minHeight).toBeGreaterThanOrEqual(52);
      expect(s.rowDanger.backgroundColor).toBe(palette.errBg);
      expect(s.rowDanger.borderColor).toBe(palette.errBorder);
      expect(s.titleDanger.color).toBe(palette.errText);
    });
  }
});

describe('the list row', () => {
  for (const name of DENSITY_PROFILES) {
    const s = entityUiStyles(densityProfiles[name]).listRow;

    it(`${name}: is a fixed-height row under a thin separator line, not a card`, () => {
      expect(s.row.minHeight).toBeGreaterThanOrEqual(56);
      expect(s.row.borderBottomWidth).toBe(1);
      expect(s.row.borderBottomColor).toBe(palette.line);
      // No card border or card ground of its own.
      expect(s.row).not.toHaveProperty('borderWidth');
      expect(s.row).not.toHaveProperty('backgroundColor');
    });
  }
});
