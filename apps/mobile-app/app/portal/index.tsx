import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { MessageCircle, Phone, TriangleAlert } from 'lucide-react-native';

import { listSiteCharges, listSites, listTickets, listVisits } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, whatsAppDigits } from '@argaman/business-rules';
import { OFFICE_PHONE, nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Note,
  SectionTitle,
  formatIsoDateLong,
  formatLocalTime,
  formatMoney,
  useAsync,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { asCustomer, isAccountOwner } from '@argaman/client-core';

/**
 * The customer's home (Portal.html): the greeting, the next visit as one
 * card with its date in the warm square, the balance on the dark surface for
 * the account owner, the recent tickets, and at the foot the three ways to
 * reach Argaman — WhatsApp, the telephone, and an emergency.
 *
 * Every read is scoped server-side to the sites this customer user may
 * reach. The counts are read together and fail independently: one refused
 * read must not blank the page.
 */

/** Enough sites for a home-screen balance; past this the card links instead. */
const BALANCE_SITES = 5;

const MONTHS = [
  'ינואר',
  'פברואר',
  'מרץ',
  'אפריל',
  'מאי',
  'יוני',
  'יולי',
  'אוגוסט',
  'ספטמבר',
  'אוקטובר',
  'נובמבר',
  'דצמבר',
];

export default function HomeScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const router = useRouter();
  const profile = useUiProfile();

  const customer = asCustomer(actor);
  const mayApprove = isAccountOwner(actor);

  const today = businessDate(new Date());
  const horizon = addDaysToIsoDate(today, 60);

  const load = useCallback(
    async () => {
      const [visits, tickets, balance] = await Promise.all([
        listVisits(api, { from: today, to: horizon, status: 'scheduled', limit: 1 }),
        listTickets(api, { limit: 3 }).catch(() => null),
        mayApprove ? readBalance() : Promise.resolve(null),
      ]);

      async function readBalance(): Promise<{ total: string; partial: boolean } | null> {
        try {
          const sites = await listSites(api, { limit: BALANCE_SITES });
          const balances = await Promise.all(
            sites.items.map(async (site) => {
              const charges = await listSiteCharges(api, site.id, { limit: 1 });
              return Number(charges.outstanding_balance);
            }),
          );
          const total = balances.reduce((sum, value) => sum + (Number.isNaN(value) ? 0 : value), 0);
          return { total: total.toFixed(2), partial: sites.meta.next_cursor != null };
        } catch {
          return null;
        }
      }

      return {
        nextVisit: visits.items[0] ?? null,
        tickets: tickets?.items ?? [],
        balance,
      };
    },
    // The dates are derived from today and change only when the day does.
    [api, today, horizon, mayApprove],
  );

  const state = useAsync(load, [api, today, mayApprove]);

  if (actorError !== null) {
    return (
      <View
        style={{ flex: 1, padding: profile.space.screenPadding, backgroundColor: palette.base }}
      >
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  const text = profile.text;

  return (
    <View style={{ flex: 1, backgroundColor: palette.base }}>
      <ScrollView
        contentContainerStyle={{ padding: profile.space.screenPadding, gap: 14, paddingBottom: 16 }}
      >
        <View style={{ gap: 2 }}>
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.heading.bold,
              color: palette.blue,
              textAlign: 'right',
            }}
          >
            שלום
          </Text>
          <Text
            style={{
              fontSize: text.screenTitle,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.ink,
              textAlign: 'right',
            }}
          >
            {actor?.full_name ?? ''}
          </Text>
          {customer?.customer_name == null ? null : (
            <Text
              style={{
                fontSize: text.help,
                fontFamily: nativeFonts.body.regular,
                color: palette.muted,
                textAlign: 'right',
              }}
            >
              {customer.customer_name}
            </Text>
          )}
        </View>

        {state.loading ? (
          <Loading />
        ) : state.error !== null ? (
          <ErrorPanel
            message={state.error}
            reference={state.errorReference}
            onRetry={state.reload}
          />
        ) : (
          <>
            <NextVisitCard
              visit={state.data?.nextVisit ?? null}
              onAll={() => router.push('/portal/visits')}
            />

            {mayApprove && state.data?.balance != null ? (
              <BalanceCard
                total={state.data.balance.total}
                partial={state.data.balance.partial}
                onOpen={() => router.push('/portal/finance')}
              />
            ) : null}

            <Button label="פתיחת קריאה חדשה" onPress={() => router.push('/portal/tickets/new')} />

            <SectionTitle>הקריאות האחרונות</SectionTitle>
            {state.data === null || state.data.tickets.length === 0 ? (
              <Note>עדיין לא נפתחו קריאות.</Note>
            ) : (
              state.data.tickets.map((ticket) => (
                <Card key={ticket.id} onPress={() => router.push(`/portal/tickets/${ticket.id}`)}>
                  <Text
                    style={{
                      fontSize: text.cardTitle,
                      fontFamily: nativeFonts.heading.bold,
                      color: palette.ink,
                      textAlign: 'right',
                    }}
                  >
                    {ticket.title}
                  </Text>
                  <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
                </Card>
              ))
            )}
            <Button
              label="כל הקריאות"
              tone="secondary"
              onPress={() => router.push('/portal/tickets')}
            />
            {mayApprove ? null : (
              <Note>חיובים, מסלול ואישור תוספות זמן פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
            )}
          </>
        )}
      </ScrollView>

      {/* The three ways to reach Argaman, always at hand (Portal.html). */}
      <View
        style={{
          flexDirection: 'row-reverse',
          gap: 10,
          padding: profile.space.screenPadding,
          paddingTop: 10,
          borderTopWidth: 1,
          borderTopColor: palette.sand,
          backgroundColor: palette.base,
        }}
      >
        <FooterAction
          label="וואטסאפ"
          icon={<MessageCircle color={palette.blueDeep} size={18} />}
          onPress={() => {
            const digits = whatsAppDigits(OFFICE_PHONE);
            if (digits !== null) void Linking.openURL(`https://wa.me/${digits}`);
          }}
        />
        <FooterAction
          label="התקשרו"
          icon={<Phone color={palette.blueDeep} size={18} />}
          onPress={() => {
            void Linking.openURL(`tel:${OFFICE_PHONE.replaceAll('-', '')}`);
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="קריאת חירום"
          onPress={() => router.push('/portal/sos/new')}
          style={{
            minHeight: profile.control.buttonMd,
            paddingHorizontal: 16,
            borderRadius: radii.md,
            borderWidth: 1.5,
            borderColor: palette.errBorder,
            backgroundColor: palette.errBg,
            flexDirection: 'row-reverse',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <TriangleAlert color={palette.errText} size={17} />
          <Text
            style={{
              fontSize: text.label,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.errText,
            }}
          >
            SOS
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

/** The next visit, with its date in the warm square (Portal.html). */
function NextVisitCard({ visit, onAll }: { visit: VisitSummary | null; onAll: () => void }) {
  const profile = useUiProfile();
  const text = profile.text;

  if (visit === null) {
    return (
      <Card emphasis>
        <SectionTitle>הביקור הבא שלכם</SectionTitle>
        <Note>אין ביקור מתוכנן כרגע. נעדכן ברגע שייקבע מועד.</Note>
        <Button label="כל הביקורים" tone="secondary" onPress={onAll} />
      </Card>
    );
  }

  const day = visit.scheduled_date.slice(8, 10);
  const monthIndex = Number(visit.scheduled_date.slice(5, 7)) - 1;

  return (
    <Card emphasis>
      <View
        style={{
          flexDirection: 'row-reverse',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <SectionTitle>הביקור הבא שלכם</SectionTitle>
        <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
      </View>
      <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 14 }}>
        <View
          style={{
            width: 62,
            height: 66,
            borderRadius: radii.md,
            backgroundColor: palette.surface,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 0,
          }}
        >
          <Text
            style={{
              fontSize: text.bigNumber - 6,
              fontFamily: nativeFonts.heading.extrabold,
              color: palette.ink,
              lineHeight: text.bigNumber - 4,
            }}
          >
            {day}
          </Text>
          <Text
            style={{
              fontSize: text.caption,
              fontFamily: nativeFonts.heading.bold,
              color: palette.muted,
            }}
          >
            {MONTHS[monthIndex] ?? ''}
          </Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text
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
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.muted,
              textAlign: 'right',
            }}
          >
            {formatIsoDateLong(visit.scheduled_date)} ·{' '}
            {formatLocalTime(visit.scheduled_start_time)}
          </Text>
        </View>
      </View>
      <Button label="כל הביקורים" tone="secondary" onPress={onAll} />
    </Card>
  );
}

/** The balance on the dark surface with the gold bar (Portal.html). */
function BalanceCard({
  total,
  partial,
  onOpen,
}: {
  total: string;
  partial: boolean;
  onOpen: () => void;
}) {
  const profile = useUiProfile();
  const text = profile.text;
  return (
    <View
      style={{
        borderRadius: radii.lg,
        backgroundColor: palette.bluePress,
        borderTopWidth: 5,
        borderTopColor: palette.gold,
        padding: profile.space.cardPadding,
        gap: 12,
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
          {partial ? 'יתרה לתשלום (חלק מהסניפים)' : 'יתרה לתשלום'}
        </Text>
        <Text
          style={{
            fontSize: text.bigNumber,
            fontFamily: nativeFonts.heading.extrabold,
            color: palette.white,
            textAlign: 'right',
          }}
        >
          {formatMoney(total)}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={onOpen}
        style={{
          minHeight: profile.control.buttonMd,
          borderRadius: radii.md,
          backgroundColor: palette.white,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          style={{
            fontSize: text.label,
            fontFamily: nativeFonts.heading.extrabold,
            color: palette.blueDeep,
          }}
        >
          לחיובים וליתרה
        </Text>
      </Pressable>
    </View>
  );
}

function FooterAction({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: React.ReactNode;
  onPress: () => void;
}) {
  const profile = useUiProfile();
  return (
    <Pressable
      accessibilityRole="button"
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
          fontSize: profile.text.label,
          fontFamily: nativeFonts.heading.bold,
          color: palette.blueDeep,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
