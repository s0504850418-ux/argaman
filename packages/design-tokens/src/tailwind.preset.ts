import { fonts, palette, radii, shadows } from './tokens.ts';

/**
 * The web's half of the tokens, shaped as a Tailwind theme.
 *
 * The admin web runs Tailwind v4, which reads its theme from CSS
 * (`theme.css` beside this package's src). This object is the same theme as
 * data: tests assert the CSS file and this preset agree, so the two copies
 * cannot drift, and a future non-v4 consumer can take the preset as-is.
 */
export const tailwindPreset = {
  theme: {
    extend: {
      colors: {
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
      },
      fontFamily: {
        heading: [fonts.heading, 'sans-serif'],
        sans: [fonts.body, 'sans-serif'],
      },
      borderRadius: {
        sm: `${String(radii.sm)}px`,
        md: `${String(radii.md)}px`,
        lg: `${String(radii.lg)}px`,
        pill: `${String(radii.pill)}px`,
      },
      boxShadow: {
        button: shadows.button,
        'card-hover': shadows.cardHover,
      },
    },
  },
} as const;
