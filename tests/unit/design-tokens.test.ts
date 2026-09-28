import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DENSITY_PROFILES,
  chipLooks,
  densityProfiles,
  gradients,
  nativeControls,
  palette,
  radii,
  shadows,
  tailwindPreset,
} from '@argaman/design-tokens';

/**
 * The tokens exist in two renderings — TypeScript (the phone, the preset)
 * and CSS (the web's Tailwind v4 theme). These tests hold the renderings to
 * one another so a colour changed in one place cannot quietly stay the old
 * value in the other, and hold the three density profiles to one shape so a
 * component written against the token names renders in all three.
 */

const themeCss = readFileSync(
  fileURLToPath(new URL('../../packages/design-tokens/theme.css', import.meta.url)),
  'utf8',
);

function cssVar(name: string): string {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(themeCss);
  if (match?.[1] === undefined) throw new Error(`theme.css does not define --${name}`);
  return match[1].trim();
}

describe('theme.css carries the same values as tokens.ts', () => {
  const colorVars: Readonly<Record<string, string>> = {
    base: palette.base,
    surface: palette.surface,
    tint: palette.tint,
    sand: palette.sand,
    line: palette.line,
    blue: palette.blue,
    'blue-deep': palette.blueDeep,
    'blue-press': palette.bluePress,
    'blue-grad-end': palette.blueGradEnd,
    ink: palette.ink,
    body: palette.body,
    muted: palette.muted,
    placeholder: palette.placeholder,
    sky: palette.sky,
    'sky-2': palette.sky2,
    'sky-border': palette.skyBorder,
    mist: palette.mist,
    mint: palette.mint,
    gold: palette.gold,
    err: palette.err,
    'err-bg': palette.errBg,
    'err-border': palette.errBorder,
    'err-text': palette.errText,
    'success-text': palette.successText,
    'warn-text': palette.warnText,
  };

  for (const [name, value] of Object.entries(colorVars)) {
    it(`--color-${name} is ${value}`, () => {
      expect(cssVar(`color-${name}`).toLowerCase()).toBe(value.toLowerCase());
    });
  }

  it('radii match the design scale 8/12/16 with a pill', () => {
    expect(cssVar('radius-sm')).toBe(`${String(radii.sm)}px`);
    expect(cssVar('radius-md')).toBe(`${String(radii.md)}px`);
    expect(cssVar('radius-lg')).toBe(`${String(radii.lg)}px`);
    expect(cssVar('radius-pill')).toBe(`${String(radii.pill)}px`);
  });

  it('shadows match', () => {
    expect(cssVar('shadow-button')).toBe(shadows.button);
    expect(cssVar('shadow-card-hover')).toBe(shadows.cardHover);
  });

  it('gradients match', () => {
    expect(cssVar('background-image-gradient-button').toLowerCase()).toBe(
      gradients.button.toLowerCase(),
    );
    expect(cssVar('background-image-gradient-dark').toLowerCase()).toBe(
      gradients.dark.toLowerCase(),
    );
  });
});

describe('the Tailwind preset carries the same values', () => {
  it('every preset colour is a palette value', () => {
    const presetColors = tailwindPreset.theme.extend.colors;
    const paletteValues = new Set(Object.values(palette).map((v) => v.toLowerCase()));
    for (const [name, value] of Object.entries(presetColors)) {
      expect(paletteValues.has(value.toLowerCase()), `preset colour ${name}`).toBe(true);
    }
  });
});

describe('the three density profiles export the same token names', () => {
  const [first, ...rest] = DENSITY_PROFILES.map((name) => densityProfiles[name]);

  function shapeOf(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) return typeof value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'name')
        .map(([key, inner]) => [key, shapeOf(inner)]),
    );
  }

  for (const profile of rest) {
    it(`${profile.name} has the same shape as ${first!.name}`, () => {
      expect(shapeOf(profile)).toEqual(shapeOf(first));
    });
  }

  it('field targets are at least 44px, per the accessibility floor', () => {
    const field = densityProfiles.field;
    expect(field.control.buttonSm).toBeGreaterThanOrEqual(44);
    expect(field.control.icon).toBeGreaterThanOrEqual(44);
    expect(field.control.input).toBeGreaterThanOrEqual(44);
  });
});

describe('the control styles per profile (snapshot)', () => {
  for (const name of DENSITY_PROFILES) {
    it(`nativeControls(${name})`, () => {
      expect(nativeControls(densityProfiles[name])).toMatchSnapshot();
    });
  }
});

describe('chip looks', () => {
  it('awaiting payment is filled blue-deep with white text', () => {
    expect(chipLooks.awaitingPayment.background).toBe(palette.blueDeep);
    expect(chipLooks.awaitingPayment.text).toBe(palette.white);
  });
  it('cancelled is outlined, not filled', () => {
    expect(chipLooks.cancelled.border).toBe(palette.sand);
    expect(chipLooks.cancelled.background).toBe(palette.white);
  });
});
