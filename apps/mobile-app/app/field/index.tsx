import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { CircleCheck, MapPin, Phone, TriangleAlert } from 'lucide-react-native';

import { getTechnicianDay, listSos } from '@argaman/api-client';
import type { SosSummary, TechnicianDay } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, evaluateVisitTransition } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Badge,
  Button,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  displayMessage,
  formatIsoDateLong,
  formatLocalTime,
  isOffline,
  newClientChangeId,
  useAsync,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import type { ChipTone } from '@argaman/design-tokens';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';
import { minutesToArrivalTarget, sosFieldQueues } from '@argaman/client-core';
import { withQueuedDay } from '@argaman/offline-core';

import { SyncBanner } from '@/components/sync-banner';
import { telephoneHref } from '@/lib/crm-helpers';
import { openNavigation } from '@/lib/maps';
import { useOffline } from '@/lib/offline';

/**
 * The technician's day (TechDay.html): a dark crown with the greeting, the
 * day's numbers and the SOS button; the offline strip under it; the current
 * or next visit as one large card with navigation, a call to the branch's
 * contact person and the arrival button;
 * an assigned emergency always first, with the red bar; and the rest of the
 * day by its hours — the completed dimmed at the foot with the mint check.
 *
 * One request per day (OFFLINE_SYNC_SPEC.md section 2): the server when it
 * answers, the phone's cache when it does not. The emergency strip is
 * live-only and simply absent with no signal — a stale emergency is worse
 * than none.
 */

type Tab = 'today' | 'tomorrow' | 'later';

const TABS: readonly Tab[] = ['today', 'tomorrow', 'later'];

const TAB_LABELS: Readonly<Record<Tab, string>> = {
  today: 'היום',
  tomorrow: 'מחר',
  later: 'בהמשך',
};

/** How many days "later" reaches, after tomorrow. */
const LATER_DAYS = 5;

const VISIT_CHIP_TONES: Readonly<Record<VisitStatus, ChipTone>> = {
  scheduled: 'planned',
  in_progress: 'inProgress',
  completed: 'done',
  cancelled: 'cancelled',
};

interface LoadedDays {
  days: { date: string; day: TechnicianDay }[];
  /** Days that could not be read with no signal and are not on the phone. */
  missing: number;
  /** The emergencies this person is working; empty with no signal. */
  mySos: SosSummary[];
}

export default function DayViewScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const { store, engine, syncNow, refresh, changes, online } = useOffline();
  const router = useRouter();
  const profile = useUiProfile();

  const today = businessDate(new Date());
  const [tab, setTab] = useState<Tab>('today');
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const employeeId = actor?.id ?? null;
  const firstName = actor?.full_name.split(' ')[0] ?? '';

  /**
   * The server when it can be reached, the cache when it cannot.
   *
   * OFFLINE_SYNC_SPEC.md §1 requires the already-loaded day to be viewable with
   * zero connectivity — the addresses, the tickets, the notes. A technician
   * standing outside a locked kitchen needs the phone number, and an error
   * screen is not an acceptable answer when the answer is already on the
   * device.
   */
  const readDay = useCallback(
    async (date: string): Promise<TechnicianDay | null> => {
      if (employeeId === null) return null;
      // With no signal the kept day answers at once, rather than after a
      // request has waited out its failure (round 2a item 0, 2026-09-29).
      if (!online && store !== null) {
        const kept = await store.getDay(date);
        if (kept !== null) return kept.payload as TechnicianDay;
      }
      try {
        return await getTechnicianDay(api, employeeId, date);
      } catch (thrown: unknown) {
        if (!isOffline(thrown) || store === null) throw thrown;
        const cached = await store.getDay(date);
        if (cached === null) throw thrown;
        return cached.payload as TechnicianDay;
      }
    },
    [api, employeeId, store, online],
  );

  const load = useCallback(async (): Promise<LoadedDays> => {
    // The assigned emergencies ride along; with no signal they are simply
    // not shown, never stale.
    const sosPromise = listSos(api, { open_only: true, limit: 50 })
      .then((result) => sosFieldQueues(result.items, actor).mine)
      .catch(() => [] as SosSummary[]);

    if (tab !== 'later') {
      const date = tab === 'today' ? today : addDaysToIsoDate(today, 1);
      const day = await readDay(date);
      return {
        days: day === null ? [] : [{ date, day }],
        missing: 0,
        mySos: await sosPromise,
      };
    }

    const dates = Array.from({ length: LATER_DAYS }, (_, offset) =>
      addDaysToIsoDate(today, offset + 2),
    );
    const results = await Promise.allSettled(dates.map((date) => readDay(date)));
    const days: LoadedDays['days'] = [];
    let missing = 0;
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        if (result.value !== null) days.push({ date: dates[index]!, day: result.value });
      } else if (isOffline(result.reason)) {
        missing += 1;
      } else {
        throw result.reason;
      }
    });
    return { days, missing, mySos: await sosPromise };
  }, [api, actor, readDay, tab, today]);

  const state = useAsync(load, [load]);

  if (actorError !== null) {
    return (
      <View
        style={{ flex: 1, padding: profile.space.screenPadding, backgroundColor: palette.base }}
      >
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  // What the phone did and has not sent yet, laid over the day: a visit
  // started in a basement reads "in progress" (round 2a item 0).
  const visits = (state.data?.days ?? []).flatMap((entry) =>
    withQueuedDay(entry.day, changes).visits.map((visit) => ({ date: entry.date, visit })),
  );

  const todayVisits = tab === 'today' ? visits.map((entry) => entry.visit) : [];
  const done = todayVisits.filter((visit) => visit.status === 'completed').length;
  const cancelled = todayVisits.filter((visit) => visit.status === 'cancelled').length;
  const planned = todayVisits.length - cancelled;
  const remaining = planned - done;
  const mySos = state.data?.mySos ?? [];

  /** The visit the day is at: in progress first, else the next scheduled. */
  const current =
    tab === 'today'
      ? (todayVisits.find((visit) => visit.status === 'in_progress') ??
        todayVisits.find((visit) => visit.status === 'scheduled') ??
        null)
      : null;

  /**
   * The branch's contact person (owner instruction, round 2a item 7,
   * 2026-09-29): "התקשר" rings them when the site has a number, and a plain
   * line says there is none otherwise — never a button that does nothing.
   * Absent on a day cached before the server sent them, which reads as none.
   */
  const contactName = current?.contact_name ?? null;
  const contactPhone = current?.contact_phone ?? null;
  const contactHref = telephoneHref(contactPhone);

  const rest = visits.filter(({ visit }) => visit.id !== current?.id);
  const upcoming = rest.filter(({ visit }) => visit.status !== 'completed');
  const completed = rest.filter(({ visit }) => visit.status === 'completed');

  const startCurrent = () => {
    if (current === null || starting || engine === null || actor?.actor_type !== 'employee') return;
    const allowed = evaluateVisitTransition({
      from: current.status,
      to: 'in_progress',
      actor: { kind: 'employee', role: actor.role, isAssignedToRecord: true },
      scheduledDate: current.scheduled_date as IsoDate,
      allTicketsTerminal: false,
      now: new Date(),
    }).ok;
    if (!allowed) {
      router.push(`/field/visits/${current.id}`);
      return;
    }
    setStarting(true);
    setStartError(null);
    void (async () => {
      try {
        await engine.queueChange({
          entity: 'visit',
          entityId: current.id,
          operation: { kind: 'visit_status', status: 'in_progress' },
          localBaseVersion: current.version,
          clientChangeId: newClientChangeId(),
        });
        await syncNow();
        await refresh();
        router.push(`/field/visits/${current.id}`);
      } catch (thrown: unknown) {
        setStartError(displayMessage(thrown));
      } finally {
        setStarting(false);
      }
    })();
  };

  const text = profile.text;
  const contactLine = {
    fontSize: text.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right' as const,
  };

  return (
    <View style={{ flex: 1, backgroundColor: palette.base }}>
      {/* The dark crown, continuous with the header above it. */}
      <View
        style={{
          backgroundColor: palette.bluePress,
          paddingHorizontal: profile.space.screenPadding,
          paddingBottom: 18,
          borderBottomStartRadius: radii.lg + 8,
          borderBottomEndRadius: radii.lg + 8,
          gap: 12,
        }}
      >
        <View
          style={{
            flexDirection: 'row-reverse',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <View style={{ gap: 2 }}>
            <Text
              style={{
                fontSize: text.help,
                fontFamily: nativeFonts.body.regular,
                color: palette.mist,
                textAlign: 'right',
              }}
            >
              {formatIsoDateLong(today)}
            </Text>
            <Text
              style={{
                fontSize: text.screenTitle,
                fontFamily: nativeFonts.heading.extrabold,
                color: palette.white,
                textAlign: 'right',
              }}
            >
              {firstName === '' ? 'היום שלך' : `היום שלך, ${firstName}`}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="קריאת חירום"
            onPress={() => router.push('/field/sos')}
            style={{
              minHeight: 48,
              paddingHorizontal: 16,
              borderRadius: radii.md,
              backgroundColor: palette.white,
              flexDirection: 'row-reverse',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <TriangleAlert color={palette.err} size={18} />
            <Text
              style={{
                fontSize: text.label,
                fontFamily: nativeFonts.heading.extrabold,
                color: palette.err,
              }}
            >
              SOS
            </Text>
          </Pressable>
        </View>

        {tab === 'today' ? (
          <>
            <View style={{ flexDirection: 'row-reverse', gap: 8 }}>
              <HeroStat value={`${String(done)} / ${String(planned)}`} label="ביקורים הושלמו" />
              <HeroStat value={String(remaining < 0 ? 0 : remaining)} label="נשארו להיום" />
              <HeroStat
                value={String(mySos.length)}
                label="SOS בטיפולך"
                accent={mySos.length > 0}
              />
            </View>
            <View
              style={{
                height: 6,
                borderRadius: radii.pill,
                backgroundColor: palette.blueDeep,
                overflow: 'hidden',
              }}
            >
              <View
                style={{
                  height: 6,
                  borderRadius: radii.pill,
                  backgroundColor: palette.gold,
                  width:
                    `${String(planned === 0 ? 0 : Math.round((done / planned) * 100))}%` as `${number}%`,
                }}
              />
            </View>
          </>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: profile.space.screenPadding,
          gap: 12,
          paddingBottom: 28,
        }}
      >
        <SyncBanner />

        <View style={{ flexDirection: 'row-reverse', gap: 8 }}>
          {TABS.map((value) => (
            <Chip
              key={value}
              label={TAB_LABELS[value]}
              active={value === tab}
              onPress={() => {
                setTab(value);
              }}
            />
          ))}
        </View>

        {state.data !== null && state.data.missing > 0 ? (
          <Note>אין קליטה: מוצגים רק הימים שכבר שמורים בטלפון. השאר יופיעו כשתחזור הקליטה.</Note>
        ) : null}

        {state.loading ? (
          <Loading />
        ) : state.error !== null && isOffline(state.cause) ? (
          // A day never read with a signal: the phone's words, not the
          // server's (round 2a item 0).
          <Note>אין רשת, והיום הזה עוד לא נשמר בטלפון. הוא יישמר לבד כשתחזור הרשת.</Note>
        ) : state.error !== null ? (
          <ErrorPanel
            message={state.error}
            reference={state.errorReference}
            onRetry={state.reload}
          />
        ) : (
          <>
            {online ? null : (
              // A live emergency and a new assignment are the server's to
              // announce (OFFLINE_SYNC_SPEC.md §1); said, not failed.
              <Note>קריאות חירום חיות ושיבוצים חדשים מתעדכנים רק כשיש רשת.</Note>
            )}
            {/* An assigned emergency outranks everything (TechDay.html). */}
            {mySos.map((sos) => (
              <SosFirstCard
                key={sos.id}
                sos={sos}
                onOpen={() => router.push(`/field/sos/${sos.id}`)}
              />
            ))}

            {startError === null ? null : <ErrorPanel message={startError} />}

            {current !== null ? (
              <Card variant="accent" emphasis>
                <View
                  style={{
                    flexDirection: 'row-reverse',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <Badge
                    label={labelFor(VISIT_STATUS_LABELS, current.status)}
                    tone={VISIT_CHIP_TONES[current.status]}
                  />
                  <Text
                    style={{
                      fontSize: text.label,
                      fontFamily: nativeFonts.heading.bold,
                      color: palette.muted,
                    }}
                  >
                    {formatLocalTime(current.scheduled_start_time)}
                  </Text>
                </View>
                <Text
                  style={{
                    fontSize: text.cardTitle + 3,
                    fontFamily: nativeFonts.heading.extrabold,
                    color: palette.ink,
                    textAlign: 'right',
                  }}
                >
                  {current.site_name}
                </Text>
                <Text
                  style={{
                    fontSize: text.body,
                    fontFamily: nativeFonts.body.regular,
                    color: palette.muted,
                    textAlign: 'right',
                  }}
                >
                  {current.site_address}
                </Text>
                {contactName === null && contactPhone === null ? null : (
                  <Text style={contactLine}>
                    איש קשר:{' '}
                    {[contactName, contactPhone].filter((part) => part !== null).join(' · ')}
                  </Text>
                )}
                {contactPhone === null ? <Text style={contactLine}>אין טלפון איש קשר</Text> : null}
                {current.tickets.slice(0, 3).map((ticket) => (
                  <Text
                    key={ticket.id}
                    style={{
                      fontSize: text.help,
                      fontFamily: nativeFonts.body.regular,
                      color: palette.muted,
                      textAlign: 'right',
                    }}
                  >
                    · {ticket.title} — {labelFor(TICKET_STATUS_LABELS, ticket.status)}
                  </Text>
                ))}
                <View style={{ flexDirection: 'row-reverse', gap: 10 }}>
                  {/* Waze first, then the phone's chooser (round 2a item 6, 2026-09-29). */}
                  <ActionLink
                    label="ניווט"
                    icon={<MapPin color={palette.blueDeep} size={18} />}
                    onPress={() => {
                      void openNavigation(current.site_address);
                    }}
                  />
                  {/* In place of "פרטי הביקור", which moved to the link below (round 2a item 7). */}
                  {contactHref === null ? null : (
                    <ActionLink
                      label="התקשר"
                      accessibilityLabel={
                        contactName === null ? 'התקשר לאיש הקשר' : `התקשר ל${contactName}`
                      }
                      icon={<Phone color={palette.blueDeep} size={18} />}
                      onPress={() => {
                        void Linking.openURL(contactHref);
                      }}
                    />
                  )}
                </View>
                {current.status === 'scheduled' ? (
                  <Button
                    label={starting ? 'מתחיל…' : 'הגעתי — התחל ביקור'}
                    size="lg"
                    onPress={startCurrent}
                    disabled={starting}
                  />
                ) : (
                  <Button
                    label="המשך בביקור"
                    size="lg"
                    onPress={() => router.push(`/field/visits/${current.id}`)}
                  />
                )}
                <Pressable
                  accessibilityRole="link"
                  onPress={() => router.push(`/field/visits/${current.id}`)}
                  style={{
                    minHeight: profile.control.buttonSm,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text
                    style={{
                      fontSize: text.body,
                      fontFamily: nativeFonts.heading.bold,
                      color: palette.blueDeep,
                      textDecorationLine: 'underline',
                    }}
                  >
                    פרטי הביקור
                  </Text>
                </Pressable>
              </Card>
            ) : null}

            {visits.length === 0 && mySos.length === 0 ? (
              <Empty
                label={
                  tab === 'later'
                    ? 'אין ביקורים משובצים בימים הקרובים.'
                    : 'אין ביקורים משובצים ליום זה.'
                }
              />
            ) : null}

            {upcoming.length > 0 ? <SectionLabel text="בהמשך היום" /> : null}
            {upcoming.map(({ date, visit }, index) => (
              <View key={visit.id} style={{ gap: 6 }}>
                {tab === 'later' && (index === 0 || upcoming[index - 1]!.date !== date) ? (
                  <Text
                    style={{
                      fontSize: text.label,
                      fontFamily: nativeFonts.heading.bold,
                      color: palette.ink,
                      textAlign: 'right',
                      marginTop: 6,
                    }}
                  >
                    {formatIsoDateLong(date)}
                  </Text>
                ) : null}
                <HourRow visit={visit} onPress={() => router.push(`/field/visits/${visit.id}`)} />
              </View>
            ))}

            {completed.length > 0 ? <SectionLabel text="בוצעו" /> : null}
            {completed.map(({ visit }) => (
              <View key={visit.id} style={{ opacity: 0.55 }}>
                <HourRow
                  visit={visit}
                  onPress={() => router.push(`/field/visits/${visit.id}`)}
                  check
                />
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function HeroStat({
  value,
  label,
  accent = false,
}: {
  value: string;
  label: string;
  accent?: boolean;
}) {
  const profile = useUiProfile();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: palette.blueDeep,
        borderRadius: radii.md,
        paddingVertical: 10,
        paddingHorizontal: 12,
        gap: 2,
      }}
    >
      <Text
        style={{
          fontSize: profile.text.cardTitle + 4,
          fontFamily: nativeFonts.heading.extrabold,
          color: accent ? palette.gold : palette.white,
          textAlign: 'right',
        }}
      >
        {value}
      </Text>
      <Text
        style={{
          fontSize: profile.text.caption,
          fontFamily: nativeFonts.body.regular,
          color: palette.mist,
          textAlign: 'right',
        }}
      >
        {label}
      </Text>
    </View>
  );
}

/** An assigned emergency: first, with the red bar (TechDay.html). */
function SosFirstCard({ sos, onOpen }: { sos: SosSummary; onOpen: () => void }) {
  const profile = useUiProfile();
  const left = minutesToArrivalTarget(sos, new Date());
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onOpen}
      style={({ pressed }) => ({
        borderRadius: radii.lg,
        borderWidth: 1,
        borderColor: palette.line,
        borderTopWidth: 5,
        borderTopColor: palette.err,
        backgroundColor: palette.white,
        padding: profile.space.cardPadding,
        gap: 6,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <Badge label={`SOS · ${sos.site_name}`} tone="sos" />
      <Text
        style={{
          fontSize: profile.text.cardTitle,
          fontFamily: nativeFonts.heading.extrabold,
          color: palette.ink,
          textAlign: 'right',
        }}
      >
        {sos.site_name}
      </Text>
      <Text
        style={{
          fontSize: profile.text.help,
          fontFamily: nativeFonts.body.regular,
          color: palette.errText,
          textAlign: 'right',
        }}
      >
        {sos.technician_arrived_at !== null
          ? 'הגעה נרשמה'
          : left >= 0
            ? `יעד הגעה בעוד ${String(left)} דקות`
            : `יעד ההגעה חלף לפני ${String(-left)} דקות`}
      </Text>
    </Pressable>
  );
}

function ActionLink({
  label,
  icon,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const profile = useUiProfile();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={{
        flex: 1,
        minHeight: profile.control.buttonMd,
        borderRadius: radii.md,
        borderWidth: 1.5,
        borderColor: palette.sand,
        backgroundColor: palette.white,
        flexDirection: 'row-reverse',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      {icon}
      <Text
        style={{
          fontSize: profile.text.body,
          fontFamily: nativeFonts.heading.bold,
          color: palette.blueDeep,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SectionLabel({ text: label }: { text: string }) {
  const profile = useUiProfile();
  return (
    <Text
      style={{
        fontSize: profile.text.cardTitle,
        fontFamily: nativeFonts.heading.bold,
        color: palette.ink,
        textAlign: 'right',
        marginTop: 4,
      }}
    >
      {label}
    </Text>
  );
}

/** One visit of the day: the hour on the right, the place, the status chip. */
function HourRow({
  visit,
  onPress,
  check = false,
}: {
  visit: TechnicianDay['visits'][number];
  onPress: () => void;
  check?: boolean;
}) {
  const profile = useUiProfile();
  const text = profile.text;
  return (
    <Card onPress={onPress}>
      <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 56, alignItems: 'center' }}>
          <Text
            style={{
              fontSize: text.cardTitle,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.ink,
            }}
          >
            {formatLocalTime(visit.scheduled_start_time)}
          </Text>
        </View>
        <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: palette.line }} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: text.body,
              fontFamily: nativeFonts.heading.bold,
              color: palette.ink,
              textAlign: 'right',
            }}
          >
            {visit.site_name}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.muted,
              textAlign: 'right',
            }}
          >
            {visit.site_address}
          </Text>
        </View>
        {check ? (
          <CircleCheck color={palette.successText} size={22} />
        ) : (
          <Badge
            label={labelFor(VISIT_STATUS_LABELS, visit.status)}
            tone={VISIT_CHIP_TONES[visit.status]}
          />
        )}
      </View>
    </Card>
  );
}
