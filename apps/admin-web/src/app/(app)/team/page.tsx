import { ChevronDown, MessageCircle, Phone } from 'lucide-react';

import { getTeamDirectory } from '@argaman/api-client';
import type { TeamDirectoryEntry } from '@argaman/api-client';
import { whatsAppDigits } from '@argaman/business-rules';
import { filterTeamDirectory, groupTeamDirectory } from '@argaman/client-core';
import { OFFICE_PHONE } from '@argaman/design-tokens';
import { hebrewCount } from '@argaman/shared-types';

import { SearchForm } from '@/components/entity-ui';
import { ErrorPanel, PageHeader, Section } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { telephoneHref } from '@/lib/crm';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * "הצוות" (owner instruction, 2026-09-28, item 12ב; grouped in the fix run
 * of 2026-10-01, finding 2): the office's published number pinned first,
 * the search across every category, then the category rows — each a
 * `<details>` opening to its people with dial and WhatsApp. Grouping is
 * this side of the wire, off the role `GET /team/directory` already
 * returns; no new endpoint and nothing beyond name, role and telephone.
 */

const OFFICE_ROW: TeamDirectoryEntry = { name: 'המשרד', role: 'office', phone: OFFICE_PHONE };

function roleLabel(role: string): string {
  if (role === 'office') return 'ארגמן';
  return (EMPLOYEE_ROLE_LABELS as Readonly<Record<string, string>>)[role] ?? role;
}

function DirectoryRow({ entry }: { entry: TeamDirectoryEntry }) {
  const tel = telephoneHref(entry.phone ?? '');
  const wa = whatsAppDigits(entry.phone);

  const body = (
    <span className="flex min-w-0 grow items-center gap-3">
      <span
        aria-hidden="true"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-pill bg-surface font-heading font-bold text-blue-deep"
      >
        {entry.name.trim().charAt(0)}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-heading text-label font-bold text-ink">{entry.name}</span>
        <span className="truncate text-detail text-muted">{roleLabel(entry.role)}</span>
      </span>
    </span>
  );

  return (
    <li className="flex items-center gap-2 rounded-lg border border-line bg-white p-3">
      {tel === null ? (
        body
      ) : (
        <a href={tel} className="flex min-w-0 grow items-center gap-3 hover:opacity-80">
          {body}
        </a>
      )}
      <span className="flex shrink-0 items-center gap-1.5" dir="ltr">
        {entry.phone == null || entry.phone === '' ? (
          <span className="text-detail text-placeholder">—</span>
        ) : (
          <span className="me-1 text-detail text-muted">{entry.phone}</span>
        )}
        {wa !== null && (
          <a
            href={`https://wa.me/${wa}`}
            aria-label={`וואטסאפ אל ${entry.name}`}
            title="וואטסאפ"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md border-[1.5px] border-sand bg-white text-success-text hover:bg-mint"
          >
            <MessageCircle aria-hidden="true" size={19} />
          </a>
        )}
        {tel !== null && (
          <a
            href={tel}
            aria-label={`חיוג אל ${entry.name}`}
            title="חיוג"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md border-[1.5px] border-sand bg-white text-blue-deep hover:bg-sky"
          >
            <Phone aria-hidden="true" size={19} />
          </a>
        )}
      </span>
    </li>
  );
}

export default async function TeamDirectoryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? '').trim();

  let entries: TeamDirectoryEntry[];
  try {
    entries = await getTeamDirectory(serverApiClient());
  } catch (error) {
    return (
      <>
        <PageHeader title="הצוות" description="העובדים הפעילים של ארגמן, בלחיצה אחת מהטלפון." />
        <ErrorPanel error={error} />
      </>
    );
  }

  const groups = groupTeamDirectory(entries);
  const matches = filterTeamDirectory(entries, q);

  return (
    <>
      <PageHeader title="הצוות" description="העובדים הפעילים של ארגמן, בלחיצה אחת מהטלפון." />
      <Section>
        <ul className="space-y-2">
          <DirectoryRow entry={OFFICE_ROW} />
        </ul>
      </Section>
      <div className="mb-4">
        <SearchForm action="/team" defaultValue={q} placeholder="חיפוש בכל הקטגוריות" />
      </div>
      {q !== '' ? (
        <Section>
          {matches.length === 0 ? (
            <p className="text-sm text-muted">אין בצוות מי שעונה על החיפוש.</p>
          ) : (
            <ul className="space-y-2">
              {matches.map((entry) => (
                <DirectoryRow key={`${entry.role}:${entry.name}`} entry={entry} />
              ))}
            </ul>
          )}
        </Section>
      ) : (
        groups.map((group) => (
          <details key={group.role} className="group/cat mb-2">
            <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 rounded-lg border border-line bg-white px-4 py-2 font-heading text-sm font-bold text-ink hover:bg-sky [&::-webkit-details-marker]:hidden">
              <span className="grow">
                {group.name}
                <span className="font-body text-detail font-normal text-muted">
                  {` · ${hebrewCount(group.entries.length, 'אדם אחד', 'אנשים')}`}
                </span>
              </span>
              <ChevronDown
                aria-hidden="true"
                size={16}
                className="shrink-0 text-placeholder transition-transform group-open/cat:rotate-180"
              />
            </summary>
            <ul className="mt-2 space-y-2">
              {group.entries.map((entry) => (
                <DirectoryRow key={`${entry.role}:${entry.name}`} entry={entry} />
              ))}
            </ul>
          </details>
        ))
      )}
    </>
  );
}
