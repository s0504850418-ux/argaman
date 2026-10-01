import { useCallback, useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { ChevronDown, ChevronUp, MessageCircle, Phone } from 'lucide-react-native';

import type { TeamDirectoryEntry } from '@argaman/api-client';
import { whatsAppDigits } from '@argaman/business-rules';
import { filterTeamDirectory, groupTeamDirectory } from '@argaman/client-core';
import { OFFICE_PHONE, nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Card,
  ErrorPanel,
  Loading,
  Note,
  SearchField,
  createChunkedStore,
  createSecureSessionStore,
  useAsync,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import { EMPLOYEE_ROLE_LABELS, hebrewCount, labelFor } from '@argaman/shared-types';

import { readTeamDirectory } from '@/lib/team-directory';

/**
 * "הצוות" (owner instruction, 2026-09-28, item 12ב; grouped in the fix run
 * of 2026-10-01, finding 2): the office's published number pinned first,
 * the search across every category, and then the category rows — name,
 * count, chevron — each opening to its people with dial and WhatsApp.
 * Grouping is this side of the wire, off the role the read already
 * carries; the cached copy answers offline exactly as before (item 13).
 *
 * One body for the staff and field surfaces; the portal never sees it.
 */

const OFFICE_ROW: TeamDirectoryEntry = { name: 'המשרד', role: 'office', phone: OFFICE_PHONE };

function roleLabel(role: string): string {
  if (role === 'office') return 'ארגמן';
  return labelFor(EMPLOYEE_ROLE_LABELS, role);
}

export function TeamDirectory() {
  const { api } = useSession();
  const profile = useUiProfile();
  const store = useMemo(() => createChunkedStore(createSecureSessionStore()), []);

  const load = useCallback(() => readTeamDirectory(api, store), [api, store]);
  const state = useAsync(load, [load]);

  if (state.loading) return <Loading />;
  if (state.error !== null || state.data === null) {
    return (
      <View style={{ flex: 1, padding: profile.space.screenPadding, gap: 10 }}>
        <ErrorPanel
          message={state.error ?? 'רשימת הצוות לא נטענה.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  return <DirectoryBody fromCache={state.data.fromCache} entries={state.data.entries} />;
}

function DirectoryBody({
  fromCache,
  entries,
}: {
  fromCache: boolean;
  entries: readonly TeamDirectoryEntry[];
}) {
  const profile = useUiProfile();
  const [q, setQ] = useState('');
  const [openRoles, setOpenRoles] = useState<readonly string[]>([]);
  const searching = q.trim() !== '';
  const groups = groupTeamDirectory(entries);
  const matches = filterTeamDirectory(entries, q);

  return (
    <ScrollView
      contentContainerStyle={{
        padding: profile.space.screenPadding,
        gap: 10,
        backgroundColor: palette.base,
        flexGrow: 1,
      }}
    >
      {fromCache ? (
        <Note>אין קליטה — מוצגת הרשימה השמורה בטלפון. היא תתעדכן כשתחזור הרשת.</Note>
      ) : null}
      <DirectoryRow entry={OFFICE_ROW} />
      <SearchField value={q} onChangeText={setQ} placeholder="חיפוש בכל הקטגוריות" />
      {searching ? (
        matches.length === 0 ? (
          <Note>אין בצוות מי שעונה על החיפוש.</Note>
        ) : (
          matches.map((entry) => <DirectoryRow key={`${entry.role}:${entry.name}`} entry={entry} />)
        )
      ) : (
        groups.map((group) => {
          const open = openRoles.includes(group.role);
          return (
            <View key={group.role} style={{ gap: 10 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                onPress={() => {
                  setOpenRoles((current) =>
                    current.includes(group.role)
                      ? current.filter((it) => it !== group.role)
                      : [...current, group.role],
                  );
                }}
                style={({ pressed }) => ({
                  minHeight: 48,
                  flexDirection: 'row-reverse',
                  alignItems: 'center',
                  gap: 8,
                  paddingHorizontal: 14,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: palette.line,
                  backgroundColor: pressed ? palette.sky : palette.white,
                })}
              >
                <Text
                  style={{
                    flex: 1,
                    fontSize: profile.text.label,
                    fontFamily: nativeFonts.heading.bold,
                    color: palette.ink,
                    textAlign: 'right',
                  }}
                >
                  {group.name}
                  <Text
                    style={{ fontFamily: nativeFonts.body.regular, color: palette.muted }}
                  >{` · ${hebrewCount(group.entries.length, 'אדם אחד', 'אנשים')}`}</Text>
                </Text>
                {open ? (
                  <ChevronUp color={palette.muted} size={18} />
                ) : (
                  <ChevronDown color={palette.muted} size={18} />
                )}
              </Pressable>
              {open
                ? group.entries.map((entry) => (
                    <DirectoryRow key={`${entry.role}:${entry.name}`} entry={entry} />
                  ))
                : null}
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

function DirectoryRow({ entry }: { entry: TeamDirectoryEntry }) {
  const profile = useUiProfile();
  const text = profile.text;
  const digits = entry.phone?.replace(/[^\d+]/g, '') ?? '';
  const tel = digits.length >= 7 ? `tel:${digits}` : null;
  const wa = whatsAppDigits(entry.phone);

  const body = (
    <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 12, flex: 1 }}>
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: radii.pill,
          backgroundColor: palette.surface,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          style={{
            fontSize: text.cardTitle,
            fontFamily: nativeFonts.heading.bold,
            color: palette.blueDeep,
          }}
        >
          {entry.name.trim().charAt(0)}
        </Text>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={{
            fontSize: text.label,
            fontFamily: nativeFonts.heading.bold,
            color: palette.ink,
            textAlign: 'right',
          }}
        >
          {entry.name}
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
          {roleLabel(entry.role)}
          {entry.phone == null || entry.phone === '' ? '' : ` · ${entry.phone}`}
        </Text>
      </View>
    </View>
  );

  return (
    <Card
      {...(tel === null
        ? {}
        : {
            onPress: () => {
              void Linking.openURL(tel);
            },
          })}
    >
      <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 8 }}>
        {body}
        {wa === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`וואטסאפ אל ${entry.name}`}
            onPress={() => {
              void Linking.openURL(`https://wa.me/${wa}`);
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: radii.md,
              borderWidth: 1.5,
              borderColor: palette.sand,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: palette.white,
            }}
          >
            <MessageCircle color={palette.successText} size={20} />
          </Pressable>
        )}
        {tel === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`חיוג אל ${entry.name}`}
            onPress={() => {
              void Linking.openURL(tel);
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: radii.md,
              borderWidth: 1.5,
              borderColor: palette.sand,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: palette.white,
            }}
          >
            <Phone color={palette.blueDeep} size={20} />
          </Pressable>
        )}
      </View>
    </Card>
  );
}
