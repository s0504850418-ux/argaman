import { describe, expect, it } from 'vitest';

import { CHIP_TONES, DENSITY_PROFILES, densityProfiles } from '@argaman/design-tokens';

import { chipLook, uiStyles } from '../../packages/mobile-core/src/ui-styles.ts';

/**
 * The phone's shared components, rendered as data in all three density
 * profiles (owner instruction, 2026-09-28, part A item 3 and part E item
 * 17). The styles module is deliberately free of React and React Native so
 * this suite can snapshot the actual numbers a screen would get — a profile
 * accidentally collapsing into another's sizes fails here, not on a device.
 */

describe('the shared component styles per profile', () => {
  for (const name of DENSITY_PROFILES) {
    it(`uiStyles(${name})`, () => {
      expect(uiStyles(densityProfiles[name])).toMatchSnapshot();
    });
  }

  it('field controls are larger than office controls, portal between them', () => {
    const office = uiStyles(densityProfiles.office);
    const field = uiStyles(densityProfiles.field);
    const portal = uiStyles(densityProfiles.portal);
    expect(field.button.lg.minHeight).toBeGreaterThan(office.button.lg.minHeight);
    expect(portal.button.lg.minHeight).toBeGreaterThan(office.button.lg.minHeight);
    expect(field.button.lg.minHeight).toBeGreaterThanOrEqual(portal.button.lg.minHeight);
    expect(field.input.fontSize).toBeGreaterThan(office.input.fontSize);
  });

  it('every field input follows the hard input rule: white ground, sand border, visible text', () => {
    for (const name of DENSITY_PROFILES) {
      const { input } = uiStyles(densityProfiles[name]);
      expect(input.backgroundColor, name).toBe('#FFFFFF');
      expect(input.borderColor, name).toBe('#E4CFB8');
      expect(input.borderWidth, name).toBe(1.5);
      // The typed text is body-colour — never white, never the placeholder's.
      expect(input.color, name).toBe('#42525F');
    }
  });
});

describe('the chip looks', () => {
  for (const tone of CHIP_TONES) {
    it(`chipLook(${tone})`, () => {
      expect(chipLook(tone)).toMatchSnapshot();
    });
  }
});
