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
    /*
     * Round 2c additions (principles 2, 6, 8): the search box with the icon
     * and no heading, the one filter button with its active count, the closed
     * select and its option sheet, the collapsed row, and the grouped list's
     * two heading levels.
     */
    searchField: {
      box: {
        minHeight: profile.control.input,
        flexDirection: 'row-reverse' as const,
        alignItems: 'center' as const,
        gap: 8,
        borderWidth: 1.5,
        borderColor: palette.sand,
        borderRadius: radii.md,
        backgroundColor: palette.white,
        paddingHorizontal: 12,
      },
      boxFocused: { borderColor: palette.blue },
      input: {
        flex: 1,
        fontSize: text.body,
        fontFamily: nativeFonts.body.regular,
        color: palette.body,
        textAlign: 'right' as const,
        paddingVertical: 0,
      },
    },
    filterButton: {
      box: {
        minHeight: profile.control.buttonSm,
        flexDirection: 'row-reverse' as const,
        alignItems: 'center' as const,
        alignSelf: 'flex-start' as const,
        gap: 6,
        borderWidth: 1.5,
        borderColor: palette.sand,
        borderRadius: radii.md,
        backgroundColor: palette.white,
        paddingHorizontal: 14,
      },
      label: {
        fontSize: text.label,
        fontFamily: nativeFonts.heading.bold,
        color: palette.blueDeep,
      },
      count: {
        minWidth: 22,
        height: 22,
        borderRadius: radii.pill,
        backgroundColor: palette.sky,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        paddingHorizontal: 5,
      },
      countText: {
        fontSize: text.caption,
        fontFamily: nativeFonts.heading.bold,
        color: palette.blueDeep,
      },
      pressed: { opacity: 0.85 },
    },
    closedSelect: {
      option: {
        minHeight: profile.control.icon,
        flexDirection: 'row-reverse' as const,
        alignItems: 'center' as const,
        justifyContent: 'space-between' as const,
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: radii.sm,
      },
      optionActive: { backgroundColor: palette.sky },
      optionText: {
        fontSize: text.body,
        fontFamily: nativeFonts.body.regular,
        color: palette.body,
        textAlign: 'right' as const,
        flexShrink: 1,
      },
      optionTextActive: { fontFamily: nativeFonts.body.bold, color: palette.blueDeep },
      optionDetail: {
        fontSize: text.help,
        fontFamily: nativeFonts.body.regular,
        color: palette.muted,
        textAlign: 'right' as const,
      },
      groupHeader: {
        fontSize: text.help,
        fontFamily: nativeFonts.heading.bold,
        color: palette.muted,
        textAlign: 'right' as const,
        paddingTop: 10,
        paddingBottom: 2,
        paddingHorizontal: 12,
      },
      list: { maxHeight: 380 },
    },
    collapsedRow: {
      header: {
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
      headerOpen: {
        borderBottomLeftRadius: 0,
        borderBottomRightRadius: 0,
      },
      title: {
        fontSize: text.label,
        fontFamily: nativeFonts.heading.bold,
        color: palette.ink,
        textAlign: 'right' as const,
        flexShrink: 1,
      },
      body: {
        borderWidth: 1,
        borderTopWidth: 0,
        borderColor: palette.line,
        borderBottomLeftRadius: radii.md,
        borderBottomRightRadius: radii.md,
        backgroundColor: palette.white,
        paddingHorizontal: 14,
        paddingVertical: 6,
      },
      pressed: { opacity: 0.85 },
    },
    groupedList: {
      business: {
        fontSize: text.cardTitle,
        fontFamily: nativeFonts.heading.bold,
        color: palette.ink,
        textAlign: 'right' as const,
        paddingTop: 12,
        paddingBottom: 2,
      },
      site: {
        fontSize: text.label,
        fontFamily: nativeFonts.body.semibold,
        color: palette.muted,
        textAlign: 'right' as const,
        paddingTop: 6,
      },
    },
    datePicker: {
      nav: {
        flexDirection: 'row-reverse' as const,
        alignItems: 'center' as const,
        justifyContent: 'space-between' as const,
      },
      navButton: {
        width: profile.control.icon,
        height: profile.control.icon,
        borderRadius: radii.md,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        borderWidth: 1,
        borderColor: palette.line,
        backgroundColor: palette.white,
      },
      monthTitle: {
        fontSize: text.cardTitle,
        fontFamily: nativeFonts.heading.bold,
        color: palette.ink,
      },
      week: { flexDirection: 'row-reverse' as const, gap: 4 },
      weekday: {
        flex: 1,
        textAlign: 'center' as const,
        fontSize: text.help,
        fontFamily: nativeFonts.heading.bold,
        color: palette.muted,
        paddingVertical: 4,
      },
      day: {
        flex: 1,
        height: profile.control.icon,
        borderRadius: radii.md,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
      },
      daySelected: { backgroundColor: palette.blue },
      dayText: {
        fontSize: text.body,
        fontFamily: nativeFonts.body.semibold,
        color: palette.body,
      },
      dayTextSelected: { color: palette.white, fontFamily: nativeFonts.heading.bold },
      dayDisabled: { opacity: 0.35 },
      grid: { gap: 4 },
      timeSection: {
        fontSize: text.help,
        fontFamily: nativeFonts.heading.bold,
        color: palette.muted,
        textAlign: 'right' as const,
        paddingTop: 8,
      },
      timeGrid: {
        flexDirection: 'row-reverse' as const,
        flexWrap: 'wrap' as const,
        gap: 6,
      },
      timeCell: {
        minWidth: profile.control.icon,
        height: profile.control.buttonSm,
        borderRadius: radii.md,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        borderWidth: 1,
        borderColor: palette.line,
        backgroundColor: palette.white,
        paddingHorizontal: 8,
      },
      timeCellSelected: { backgroundColor: palette.blue, borderColor: palette.blue },
      timeText: {
        fontSize: text.body,
        fontFamily: nativeFonts.body.semibold,
        color: palette.body,
      },
      timeTextSelected: { color: palette.white },
    },
  };
}
