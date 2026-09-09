import { z } from 'zod';

import { SITE_STATUSES } from '@argaman/shared-types';

import { paginationSchema, uuidSchema } from './primitives.ts';

/**
 * Site request schemas.
 *
 * `GET /sites` is one resource with two audiences (API_CONTRACTS.md section
 * 4): staff read every site in the tenant, a customer user reads the sites
 * their access list allows. The query shape is the same for both — the scope
 * difference is decided server-side from the actor, never from a parameter,
 * because a parameter is something a caller can change.
 */

export const listSitesQuerySchema = paginationSchema.extend({
  customer_id: uuidSchema.nullish(),
  status: z.enum(SITE_STATUSES).nullish(),
});

export type ListSitesQuery = z.infer<typeof listSitesQuerySchema>;
