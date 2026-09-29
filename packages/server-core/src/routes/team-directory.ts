import { assertAuthorized } from '../authorization.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The team directory (owner instruction, 2026-09-28, item 12ב): the active
 * employees' name, role and telephone, for every staff role — the one list a
 * technician in the field opens to ring a colleague.
 *
 * Deliberately not `GET /employees`: that is the dispatcher's list, whose
 * matrix row excludes the technician, and it carries email-adjacent detail
 * and territory. This returns the projection fields and nothing else — no
 * email, no pay, no territory — under its own matrix row (`team_directory`),
 * which grants read to all four staff roles and to neither customer role.
 * The employee id joined the projection 2026-09-29 (round 2b item 7): the
 * SOS pass-on picker is built from this list, and acting on a colleague
 * takes their id; an id names a row the caller may already see everywhere a
 * call or visit carries it. RLS on `employees` is unchanged on purpose:
 * row-level security cannot narrow columns, so widening it would expose the
 * whole row; the narrowing lives here, at the API layer, where columns can
 * be chosen.
 *
 * Sorted as the owner listed it: management, then the senior technicians,
 * then the office, then the technicians; by name inside each. The office
 * telephone row is the client's (`OFFICE_PHONE` in design-tokens), pinned
 * first on every screen that renders this list.
 */

interface DirectoryRow {
  id: string;
  name: string;
  role: string;
  phone: string | null;
}

export const teamDirectoryRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/team/directory',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'team_directory',
      action: 'read',
    });

    const rows = await database.query<DirectoryRow>(
      `select id, full_name as name, role::text as role, phone
         from public.employees
        where status = 'active'
          and deleted_at is null
        order by case role::text
                   when 'owner_admin' then 1
                   when 'senior_technician' then 2
                   when 'office_staff' then 3
                   else 4
                 end,
                 full_name`,
      [],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const teamDirectoryRoutes = [teamDirectoryRoute];
