import { cardShadow, nativeFonts, palette, radii } from '@argaman/design-tokens';
import type { DensityProfile } from '@argaman/design-tokens';

/**
 * The entity-screen primitives' styles (round 2b items 10א/10ב/10ה), computed
 * from a density profile and free of React Native, like ui-styles.ts, so a
 * Node test can hold the numbers without a native runtime.
 *
 * Three surfaces, three shapes:
 *
 *   * the bottom sheet — the one window a short action opens into;
 *   * the action row — the 52px line under "עוד פעולות" that names the
 *     action and explains it in one sentence;
 *   * the list row — the fixed three-line row a list is made of, separated
 *     by a thin line rather than boxed into a card.
 */
export function entityUiStyles(profile: DensityProfile) {
  const text = profile.text;

  return {
    sheet: {
      root: { flex: 1, justifyContent: 'flex-end' as const },
      backdrop: {
        position: 'absolute' as const,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        backgroundColor: palette.bluePress,
        opacity: 0.45,
      },
      card: {
        borderTopLeftRadius: radii.lg,
        borderTopRightRadius: radii.lg,
        backgroundColor: palette.white,
        paddingTop: 12,
        paddingHorizontal: profile.space.cardPadding + 4,
        paddingBottom: profile.space.cardPadding + 14,
        gap: 12,
        ...cardShadow,
      },
      handle: {
        width: 44,
        height: 5,
        borderRadius: radii.pill,
        backgroundColor: palette.sand,
        alignSelf: 'center' as const,
      },
      title: {
        fontSize: text.cardTitle + 2,
        fontFamily: nativeFonts.heading.extrabold,
        color: palette.ink,
        textAlign: 'right' as const,
      },
      titleDanger: { color: palette.errText },
      explanation: {
        fontSize: text.help,
        fontFamily: nativeFonts.body.regular,
        color: palette.muted,
        textAlign: 'right' as const,
        lineHeight: Math.round(text.help * 1.5),
      },
      actions: { flexDirection: 'row-reverse' as const, gap: 10, marginTop: 4 },
      action: { flexGrow: 1, flexBasis: 0 },
    },
    actionRow: {
      row: {
        minHeight: 52,
        flexDirection: 'row-reverse' as const,
        alignItems: 'center' as const,
        justifyContent: 'space-between' as const,
        gap: 12,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: palette.line,
        backgroundColor: palette.white,
      },
      rowDanger: { borderColor: palette.errBorder, backgroundColor: palette.errBg },
      pressed: { opacity: 0.85 },
      body: { flexShrink: 1, gap: 2 },
      title: {
        fontSize: text.label,
        fontFamily: nativeFonts.heading.bold,
        color: palette.ink,
        textAlign: 'right' as const,
      },
      titleDanger: { color: palette.errText },
      explanation: {
        fontSize: text.help,
        fontFamily: nativeFonts.body.regular,
        color: palette.placeholder,
        textAlign: 'right' as const,
      },
      explanationDanger: { color: palette.errText, opacity: 0.8 },
    },
    listRow: {
      row: {
        minHeight: 64,
        justifyContent: 'center' as const,
        gap: 2,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: palette.line,
      },
      top: {
        flexDirection: 'row-reverse' as const,
        alignItems: 'center' as const,
        justifyContent: 'space-between' as const,
        gap: 10,
      },
      title: {
        fontSize: text.body,
        fontFamily: nativeFonts.body.semibold,
        color: palette.body,
        textAlign: 'right' as const,
        flexShrink: 1,
      },
      line: {
        fontSize: text.help,
        fontFamily: nativeFonts.body.regular,
        color: palette.muted,
        textAlign: 'right' as const,
      },
      pressed: { opacity: 0.7 },
    },
  };
}
