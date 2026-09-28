import { MessageCircle, Phone } from 'lucide-react';

import { getTeamDirectory } from '@argaman/api-client';
import type { TeamDirectoryEntry } from '@argaman/api-client';
import { whatsAppDigits } from '@argaman/business-rules';
import { OFFICE_PHONE } from '@argaman/design-tokens';

import { ErrorPanel, PageHeader, Section } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { telephoneHref } from '@/lib/crm';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * "הצוות" (owner instruction, 2026-09-28, item 12ב): the active employees'
 * name, role and telephone, from `GET /team/directory` — the same endpoint
 * the phone uses. The office is always the first row, with its published
 * number; the server sorts the rest management first, then seniors, the
 * office and the technicians.
 *
 * Every row telephones on press, and the WhatsApp mark opens the same
 * number there. Nothing else is shown, because nothing else is returned.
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

export default async function TeamDirectoryPage() {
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

  return (
    <>
      <PageHeader title="הצוות" description="העובדים הפעילים של ארגמן, בלחיצה אחת מהטלפון." />
      <Section>
        <ul className="space-y-2">
          {[OFFICE_ROW, ...entries].map((entry) => (
            <DirectoryRow key={`${entry.role}:${entry.name}`} entry={entry} />
          ))}
        </ul>
      </Section>
    </>
  );
}
