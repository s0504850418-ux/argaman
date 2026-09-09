import { EMPLOYEE_ROLES } from '@argaman/shared-types';
import { paginationSchema } from '@argaman/shared-validation';
import { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The staff list.
 *
 * PERMISSION_MATRIX.md already grants `employees (R)` to owner_admin,
 * senior_technician and office_staff; this is that row, and nothing more. It
 * exists because assigning a technician to a visit is impossible without a list
 * of technicians to choose from.
 *
 * Only what a dispatcher needs is returned. The auth identity is deliberately
 * absent: nothing in the interface needs it, and a list endpoint is a poor
 * place to hand out account identifiers.
 */

const listEmployeesQuerySchema = paginationSchema.extend({
  role: z.enum(EMPLOYEE_ROLES).nullish(),
});

type ListEmployeesQuery = z.infer<typeof listEmployeesQuerySchema>;

interface EmployeeRow {
  id: string;
  full_name: string;
  role: string;
  phone: string | null;
  territory: string | null;
}

export const listEmployeesRoute: RouteDefinition<never, ListEmployeesQuery> = {
  method: 'GET',
  pattern: '/employees',
  querySchema: listEmployeesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'employees',
      action: 'read',
    });

    const rows = await database.query<EmployeeRow>(
      `select id, full_name, role::text as role, phone, territory
         from public.employees
        where status = 'active'
          and deleted_at is null
          and ($1::text is null or role::text = $1::text)
        order by full_name
        limit $2`,
      [query.role ?? null, query.limit],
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

export const employeeRoutes = [listEmployeesRoute];
