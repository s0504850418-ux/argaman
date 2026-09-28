import { palette, radii } from './tokens.ts';
import type { DensityProfile } from './tokens.ts';

/**
 * The tokens as React Native wants them: plain style fragments to spread
 * into a StyleSheet. No react-native import — these are data, and keeping
 * the package dependency-free lets Node tests read it as it is.
 *
 * React Native has no CSS gradients or box-shadows; the dark gradient
 * surface is drawn as solid bluePress→blueDeep (darkSurface), and shadows
 * are the elevation fragments below.
 */

/** Android elevation + iOS shadow for a raised primary button. */
export const buttonShadow = {
  shadowColor: palette.blueDeep,
  shadowOpacity: 0.45,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 6 },
  elevation: 4,
} as const;

/** Android elevation + iOS shadow for an emphasised card. */
export const cardShadow = {
  shadowColor: palette.ink,
  shadowOpacity: 0.18,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 8 },
  elevation: 2,
} as const;

/** The solid stand-in for the web's dark gradient surface. */
export const darkSurface = {
  backgroundColor: palette.bluePress,
} as const;

/**
 * The loaded font names on the phone (expo-font via @expo-google-fonts).
 * Static TTFs are one family per weight, so a style names the exact face
 * and never sets fontWeight beside it — Android would drop the family.
 */
export const nativeFonts = {
  heading: {
    medium: 'Heebo_500Medium',
    bold: 'Heebo_700Bold',
    extrabold: 'Heebo_800ExtraBold',
  },
  body: {
    regular: 'Assistant_400Regular',
    semibold: 'Assistant_600SemiBold',
    bold: 'Assistant_700Bold',
  },
} as const;

export interface NativeControlStyles {
  /** Shared input look: white ground, sand border, visible typed text. */
  input: {
    minHeight: number;
    borderWidth: number;
    borderColor: string;
    borderRadius: number;
    backgroundColor: string;
    color: string;
    fontSize: number;
    paddingHorizontal: number;
    textAlign: 'right';
  };
  inputFocused: { borderColor: string; backgroundColor: string };
  inputError: { borderColor: string };
  button: {
    sm: { minHeight: number; borderRadius: number; paddingHorizontal: number };
    md: { minHeight: number; borderRadius: number; paddingHorizontal: number };
    lg: { minHeight: number; borderRadius: number; paddingHorizontal: number };
  };
  buttonText: { sm: number; md: number; lg: number };
  icon: { width: number; height: number; borderRadius: number };
}

/** The profile's control styles, ready to spread into a StyleSheet. */
export function nativeControls(profile: DensityProfile): NativeControlStyles {
  return {
    input: {
      minHeight: profile.control.input,
      borderWidth: 1.5,
      borderColor: palette.sand,
      borderRadius: radii.md,
      backgroundColor: palette.white,
      color: palette.body,
      fontSize: profile.text.body,
      paddingHorizontal: 14,
      textAlign: 'right',
    },
    inputFocused: { borderColor: palette.blue, backgroundColor: palette.white },
    inputError: { borderColor: palette.err },
    button: {
      sm: { minHeight: profile.control.buttonSm, borderRadius: radii.md, paddingHorizontal: 16 },
      md: { minHeight: profile.control.buttonMd, borderRadius: radii.md, paddingHorizontal: 20 },
      lg: { minHeight: profile.control.buttonLg, borderRadius: radii.md, paddingHorizontal: 24 },
    },
    buttonText: {
      sm: profile.text.buttonSm,
      md: profile.text.buttonMd,
      lg: profile.text.buttonLg,
    },
    icon: {
      width: profile.control.icon,
      height: profile.control.icon,
      borderRadius: radii.md,
    },
  };
}
