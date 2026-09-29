import {
  buttonShadow,
  cardShadow,
  chipLooks,
  nativeControls,
  nativeFonts,
  palette,
  radii,
} from '@argaman/design-tokens';
import type { ChipTone, DensityProfile } from '@argaman/design-tokens';

/**
 * The shared components' styles, computed from a density profile.
 *
 * Kept apart from ui.tsx and free of React and React Native so a Node test
 * can snapshot the three profiles' renderings as data
 * (tests/unit/mobile-ui-profiles.test.ts) without a native runtime.
 *
 * Fonts are the loaded static faces (see design-tokens nativeFonts): a style
 * names the exact face and never sets fontWeight beside it — Android drops a
 * custom family when a weight is asked of it.
 */
export function uiStyles(profile: DensityProfile) {
  const controls = nativeControls(profile);
  const text = profile.text;

  return {
    screen: {
      flex: 1,
      padding: profile.space.screenPadding,
      gap: 12,
      backgroundColor: palette.base,
    },
    sectionTitle: {
      fontSize: text.cardTitle,
      fontFamily: nativeFonts.heading.bold,
      color: palette.ink,
      textAlign: 'right' as const,
      marginTop: 8,
    },
    centred: {
      flex: 1,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      gap: 8,
      padding: 24,
    },
    muted: {
      fontSize: text.body,
      fontFamily: nativeFonts.body.regular,
      textAlign: 'center' as const,
      color: palette.muted,
    },
    errorPanel: {
      gap: 8,
      padding: 12,
      borderRadius: radii.md,
      borderWidth: 1,
      borderColor: palette.errBorder,
      backgroundColor: palette.errBg,
    },
    errorText: {
      fontSize: text.body,
      fontFamily: nativeFonts.body.semibold,
      textAlign: 'right' as const,
      color: palette.errText,
    },
    reference: {
      fontSize: text.help,
      fontFamily: nativeFonts.body.regular,
      textAlign: 'right' as const,
      color: palette.errText,
      opacity: 0.75,
    },
    button: {
      md: {
        ...controls.button.md,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
      },
      sm: {
        ...controls.button.sm,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
      },
      lg: {
        ...controls.button.lg,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
      },
    },
    buttonTone: {
      primary: { backgroundColor: palette.blue, ...buttonShadow },
      secondary: {
        backgroundColor: palette.white,
        borderWidth: 1.5,
        borderColor: palette.sand,
      },
      ghost: { backgroundColor: 'transparent' },
      danger: {
        backgroundColor: palette.errBg,
        borderWidth: 1.5,
        borderColor: palette.errBorder,
      },
    },
    buttonLabel: {
      md: { fontSize: controls.buttonText.md, fontFamily: nativeFonts.heading.bold },
      sm: { fontSize: controls.buttonText.sm, fontFamily: nativeFonts.heading.bold },
      lg: { fontSize: controls.buttonText.lg, fontFamily: nativeFonts.heading.extrabold },
    },
    buttonLabelTone: {
      primary: { color: palette.white },
      secondary: { color: palette.blueDeep },
      ghost: { color: palette.blueDeep },
      danger: { color: palette.errText },
    },
    buttonPressed: { opacity: 0.85 },
    buttonDisabled: { opacity: 0.45 },
    row: {
      flexDirection: 'row-reverse' as const,
      justifyContent: 'space-between' as const,
      gap: 12,
      paddingVertical: 4,
    },
    rowLabel: {
      fontSize: text.body,
      fontFamily: nativeFonts.body.regular,
      color: palette.muted,
      textAlign: 'right' as const,
    },
    rowValue: {
      fontSize: text.body,
      fontFamily: nativeFonts.body.semibold,
      color: palette.body,
      textAlign: 'left' as const,
      flexShrink: 1,
    },
    badge: {
      alignSelf: 'flex-end' as const,
      paddingVertical: 3,
      paddingHorizontal: 10,
      borderRadius: radii.pill,
    },
    badgeText: {
      fontSize: text.help,
      fontFamily: nativeFonts.heading.bold,
    },
    card: {
      gap: 6,
      padding: profile.space.cardPadding,
      borderRadius: radii.lg,
      borderWidth: 1,
      borderColor: palette.line,
      backgroundColor: palette.white,
    },
    cardAccent: {
      borderTopWidth: 4,
      borderTopColor: palette.blue,
    },
    cardEmphasis: cardShadow,
    cardDark: {
      gap: 6,
      padding: profile.space.cardPadding,
      borderRadius: radii.lg,
      backgroundColor: palette.bluePress,
    },
    cardPressed: { opacity: 0.85 },
    loadMore: { gap: 8, marginTop: 4 },
    note: {
      fontSize: text.body,
      fontFamily: nativeFonts.body.regular,
      textAlign: 'right' as const,
      color: palette.muted,
      lineHeight: Math.round(text.body * 1.5),
    },
    /** "נשמר ✓" — the small acknowledgement beside a control whose save landed. */
    savedFlash: {
      alignSelf: 'flex-end' as const,
      fontSize: text.help,
      fontFamily: nativeFonts.body.semibold,
      color: palette.successText,
      backgroundColor: palette.mint,
      borderRadius: radii.pill,
      paddingVertical: 2,
      paddingHorizontal: 10,
      overflow: 'hidden' as const,
      textAlign: 'right' as const,
    },
    dimmed: { opacity: 0.45 },
    chip: {
      minHeight: Math.max(36, profile.control.buttonSm - 8),
      justifyContent: 'center' as const,
      paddingVertical: 6,
      paddingHorizontal: 14,
      borderRadius: radii.pill,
      borderWidth: 1.5,
      borderColor: palette.sand,
      backgroundColor: palette.white,
    },
    chipActive: { borderColor: palette.blue, backgroundColor: palette.sky },
    chipText: {
      fontSize: text.help,
      fontFamily: nativeFonts.heading.medium,
      textAlign: 'right' as const,
      color: palette.body,
    },
    chipTextActive: { color: palette.blueDeep, fontFamily: nativeFonts.heading.bold },
    field: { gap: 6 },
    fieldLabel: {
      fontSize: text.label,
      fontFamily: nativeFonts.heading.bold,
      textAlign: 'right' as const,
      color: palette.ink,
    },
    input: controls.input,
    inputFocused: controls.inputFocused,
    inputError: controls.inputError,
    inputMultiline: { minHeight: 96, textAlignVertical: 'top' as const, paddingVertical: 12 },
    fieldError: {
      fontSize: text.help,
      fontFamily: nativeFonts.body.regular,
      textAlign: 'right' as const,
      color: palette.errText,
    },
    eyeButton: {
      position: 'absolute' as const,
      left: 4,
      top: 4,
      width: 44,
      height: 44,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      borderRadius: radii.sm,
    },
    /*
     * Round 2a (2026-09-29): the date/time box that opens the phone's own
     * picker (item 5), and the confirmation window every new question uses
     * instead of Alert.alert.
     */
    pickerValue: {
      fontSize: controls.input.fontSize,
      fontFamily: nativeFonts.body.regular,
      textAlign: 'right' as const,
      color: palette.body,
    },
    pickerPlaceholder: {
      fontSize: controls.input.fontSize,
      fontFamily: nativeFonts.body.regular,
      textAlign: 'right' as const,
      color: palette.placeholder,
    },
    pickerBox: { justifyContent: 'center' as const },
    pickerClear: {
      fontSize: text.help,
      fontFamily: nativeFonts.heading.bold,
      textAlign: 'right' as const,
      color: palette.blueDeep,
      paddingVertical: 4,
    },
    dialogRoot: {
      flex: 1,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      padding: 20,
    },
    dialogBackdrop: {
      position: 'absolute' as const,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: palette.bluePress,
      opacity: 0.45,
    },
    dialogCard: {
      width: '100%' as const,
      maxWidth: 420,
      gap: 12,
      padding: profile.space.cardPadding + 4,
      borderRadius: radii.lg,
      backgroundColor: palette.white,
      ...cardShadow,
    },
    dialogTitle: {
      fontSize: text.cardTitle,
      fontFamily: nativeFonts.heading.bold,
      textAlign: 'right' as const,
      color: palette.ink,
    },
    dialogActions: { gap: 8, marginTop: 4 },
  };
}

/** The chip look for a tone, shared with the web (Main.html "סטטוסים"). */
export function chipLook(tone: ChipTone) {
  const look = chipLooks[tone];
  return {
    badge: {
      backgroundColor: look.background,
      ...(look.border === null ? {} : { borderWidth: 1, borderColor: look.border }),
    },
    text: { color: look.text },
  };
}
