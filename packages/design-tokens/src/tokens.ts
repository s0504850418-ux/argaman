/**
 * The Argaman design language, as the owner approved it
 * (Claude outputs/design-reference/Main.html — the source of truth).
 *
 * This file is the only place in the repository where a colour, a gradient,
 * a shadow or a type size is written as a literal. Everything else — the web
 * components, the React Native components, the Tailwind theme — reads from
 * here, and a unit test (tests/unit/design-hardcoded-styles.test.ts) fails
 * any file under apps/** or packages/mobile-core/** that writes one of its
 * own.
 */

/** The palette, exactly as Main.html names it. */
export const palette = {
  /** Warm cream page background. */
  base: '#FDF7F0',
  /** Warm secondary surface. */
  surface: '#F9EADA',
  /** Lighter warm fill: table row separators, progress track, date square. */
  tint: '#F6E6D6',
  /** Warm border for inputs and secondary buttons. */
  sand: '#E4CFB8',
  /** Hairline border for cards and dividers. */
  line: '#EBDBC8',
  /** Primary action blue. */
  blue: '#1C7FC4',
  /** Deep blue: links, secondary-button text, filled "awaiting payment" chip. */
  blueDeep: '#12557F',
  /** Pressed / darkest blue. */
  bluePress: '#0F4569',
  /** The bottom stop of the primary-button gradient. */
  blueGradEnd: '#166FAF',
  /** Headings and large numbers. */
  ink: '#0D4F6C',
  /** Body text. */
  body: '#42525F',
  /** Secondary text. */
  muted: '#5C6B77',
  /** Placeholder text — never the same colour as typed text. */
  placeholder: '#8A96A0',
  /** Light blue fill: planned chips, active menu item, focus ring. */
  sky: '#DCEBF8',
  /** Stronger light blue: chart bars, secondary emphasis. */
  sky2: '#C9E0F4',
  /** Border for sky chips. */
  skyBorder: '#B9D5EE',
  /** Muted text on a dark surface. */
  mist: '#C9D8E3',
  /** Soft green fill: completed. */
  mint: '#E1EFEB',
  /** Warm gold: in-progress chips, dark-card accent bar, offline badge. */
  gold: '#E9C79B',
  /** Error / SOS red. */
  err: '#B3261E',
  /** Error background. */
  errBg: '#FBF1EF',
  /** Error border. */
  errBorder: '#E7B4AE',
  /** Error text on errBg. */
  errText: '#7A1F17',
  /** Success text on mint. */
  successText: '#1F5F4A',
  /** Warning text on tint/gold. */
  warnText: '#6B4E1A',
  white: '#FFFFFF',
} as const;

export type PaletteName = keyof typeof palette;

/** CSS gradients (web). React Native draws these as solid blueDeep surfaces. */
export const gradients = {
  /** Primary button. */
  button: `linear-gradient(180deg, ${palette.blue}, ${palette.blueGradEnd})`,
  /** Dark surface: dark cards, the field header. */
  dark: `linear-gradient(160deg, ${palette.bluePress}, ${palette.blueDeep}, ${palette.blueGradEnd})`,
} as const;

/** CSS shadows (web). React Native uses elevation + shadow fragments from native.ts. */
export const shadows = {
  button: '0 10px 24px -10px rgba(18, 85, 127, 0.75)',
  cardHover: '0 16px 32px -20px rgba(13, 79, 108, 0.35)',
} as const;

/** Corner radii. */
export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

/**
 * Typography. Heebo 500/700/800 carries headings, buttons, labels and
 * numbers; Assistant 400/600/700 carries body text. The web loads both
 * through next/font (Google Fonts); the phone loads them through expo-font.
 */
export const fonts = {
  heading: 'Heebo',
  body: 'Assistant',
  headingWeights: [500, 700, 800],
  bodyWeights: [400, 600, 700],
} as const;

export const DENSITY_PROFILES = ['office', 'field', 'portal'] as const;
export type DensityProfileName = (typeof DENSITY_PROFILES)[number];

/**
 * One density profile: every size a component needs, under the same names in
 * all three profiles, so a component written once renders densely at a desk,
 * large in the field and calm in the customer's hand.
 */
export interface DensityProfile {
  name: DensityProfileName;
  /** Control heights, px. */
  control: {
    buttonSm: number;
    buttonMd: number;
    buttonLg: number;
    /** Text field / select height. */
    input: number;
    /** Minimum hit target for icon-only controls. */
    icon: number;
  };
  /** Type sizes, px. */
  text: {
    screenTitle: number;
    cardTitle: number;
    body: number;
    label: number;
    help: number;
    /** Timestamps and the smallest annotations. */
    caption: number;
    bigNumber: number;
    buttonSm: number;
    buttonMd: number;
    buttonLg: number;
  };
  /** Base spacing unit and screen padding, px. */
  space: {
    unit: number;
    screenPadding: number;
    cardPadding: number;
  };
}

/** Desktop office: dense. The web is always this profile. */
export const officeProfile: DensityProfile = {
  name: 'office',
  control: { buttonSm: 34, buttonMd: 42, buttonLg: 44, input: 46, icon: 42 },
  text: {
    screenTitle: 24,
    cardTitle: 16,
    body: 14,
    label: 14,
    help: 12,
    caption: 11,
    bigNumber: 28,
    buttonSm: 13,
    buttonMd: 14,
    buttonLg: 15,
  },
  space: { unit: 4, screenPadding: 28, cardPadding: 18 },
};

/** Technician's phone: large targets, high contrast. */
export const fieldProfile: DensityProfile = {
  name: 'field',
  control: { buttonSm: 44, buttonMd: 52, buttonLg: 56, input: 52, icon: 44 },
  text: {
    screenTitle: 26,
    cardTitle: 18,
    body: 16,
    label: 15,
    help: 13,
    caption: 12,
    bigNumber: 30,
    buttonSm: 15,
    buttonMd: 17,
    buttonLg: 18,
  },
  space: { unit: 4, screenPadding: 16, cardPadding: 16 },
};

/** Customer's phone: minimal, unhurried. */
export const portalProfile: DensityProfile = {
  name: 'portal',
  control: { buttonSm: 44, buttonMd: 48, buttonLg: 52, input: 50, icon: 44 },
  text: {
    screenTitle: 28,
    cardTitle: 17,
    body: 16,
    label: 15,
    help: 13,
    caption: 12,
    bigNumber: 32,
    buttonSm: 15,
    buttonMd: 16,
    buttonLg: 17,
  },
  space: { unit: 4, screenPadding: 20, cardPadding: 18 },
};

export const densityProfiles: Readonly<Record<DensityProfileName, DensityProfile>> = {
  office: officeProfile,
  field: fieldProfile,
  portal: portalProfile,
};

/** The office telephone number, always the first row of the team directory. */
export const OFFICE_PHONE = '050-725-1439';
