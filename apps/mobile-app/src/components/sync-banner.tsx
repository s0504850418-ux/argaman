import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import { useUiProfile } from '@argaman/mobile-core';

import { useOffline } from '@/lib/offline';

/**
 * The offline strip (owner instruction, 2026-09-28, item 13; the indicator
 * OFFLINE_SYNC_SPEC.md §8 requires): with no network, on gold, the owner's
 * sentence (round 2a item 0, 2026-09-29) — "אין אינטרנט. העבודה נשמרת בטלפון
 * ותישלח לבד כשתחזור הרשת." — and how many actions are waiting; "מסנכרן" on sky while queued work drains, and
 * nothing at all once everything is on the server. Items that failed or
 * conflicted outrank both, in the error red — never silent.
 *
 * Explicitly not a passive icon: it says how many items are waiting, and it
 * opens the screen that lists them. The requirement exists because a
 * technician who believes a job is filed and finds out three days later that
 * it never left the phone has been let down by the interface, not by the
 * network.
 */
/** The owner's words (round 2a item 0), shown whenever there is no network. */
export const OFFLINE_BANNER_TEXT = 'אין אינטרנט. העבודה נשמרת בטלפון ותישלח לבד כשתחזור הרשת.';

export function SyncBanner() {
  const { summary, online, degraded } = useOffline();
  const router = useRouter();
  const profile = useUiProfile();

  const waiting = summary.pendingChanges + summary.pendingPhotos;
  const needsAttention = summary.failed + summary.unacknowledgedConflicts;

  if (waiting === 0 && needsAttention === 0 && online && !degraded) return null;

  const look =
    needsAttention > 0
      ? { background: palette.errBg, border: palette.errBorder, text: palette.errText }
      : !online
        ? { background: palette.tint, border: palette.gold, text: palette.warnText }
        : { background: palette.sky, border: palette.skyBorder, text: palette.blueDeep };

  const lines: string[] = [];
  if (needsAttention > 0) {
    lines.push(`${String(needsAttention)} פריטים דורשים טיפול — הקישו לפרטים`);
  }
  if (!online) {
    lines.push(OFFLINE_BANNER_TEXT);
    if (waiting > 0) lines.push(`${String(waiting)} פעולות ממתינות לשליחה`);
  } else if (waiting > 0) {
    lines.push(`מסנכרן · ${String(waiting)} פעולות`);
  }
  if (degraded) {
    lines.push('האחסון המוצפן אינו זמין. נתונים יישמרו עד לסגירת האפליקציה בלבד.');
  }

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push('/field/sync')}
      style={{
        borderRadius: radii.sm + 2,
        borderWidth: 1,
        borderColor: look.border,
        backgroundColor: look.background,
        paddingVertical: 8,
        paddingHorizontal: 14,
      }}
    >
      <View style={{ gap: 2 }}>
        {lines.map((line) => (
          <Text
            key={line}
            style={{
              fontSize: profile.text.help,
              fontFamily: nativeFonts.heading.bold,
              color: look.text,
              textAlign: 'right',
            }}
          >
            {line}
          </Text>
        ))}
      </View>
    </Pressable>
  );
}
