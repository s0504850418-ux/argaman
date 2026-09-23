import { asBranded } from '@argaman/shared-types';
import type { SiteId } from '@argaman/shared-types';
import { generateVisitsSchema } from '@argaman/shared-validation';
import type { GenerateVisitsInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { success } from '../http.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { rollVisitWindow } from '../scheduling-service.ts';

/**
 * Filling the rolling six-month window.
 *
 * Visits are generated forward on a rolling basis rather than once at signup,
 * so the calendar always reaches six months out however long ago the site
 * joined. Something has to move that window along; this is the entry point a
 * scheduled invocation calls, and the one the office uses when they want to
 * see the effect of a change immediately rather than tomorrow.
 *
 * Safe to run repeatedly, which is what Doc 2 section 11 asks of every
 * scheduled job. The generator is deterministic and is told which dates are
 * already taken, so a second run creates nothing and reports zero.
 *
 * Authorized as `site_plans` / create. Generating a site's visits is the
 * schedule half of applying a plan, and PERMISSION_MATRIX.md gives that row to
 * management and the office — the same two roles that may change a plan in the
 * first place. It is not a new permission.
 */
export const generateVisitsRoute: RouteDefinition<GenerateVisitsInput, never> = {
  method: 'POST',
  pattern: '/scheduling/generate',
  bodySchema: generateVisitsSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    if (body.site_id != null) {
      // Loaded first so a site outside the caller's reach reads as not found
      // rather than as a refusal that confirms it exists.
      await loadSite(database, body.site_id);
    }

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'create',
      ...(body.site_id != null ? { siteId: asBranded<SiteId>(body.site_id) } : {}),
    });

    // The same roll the daily job performs (DECISIONS.md section 24), here on
    // demand and optionally for one site.
    const outcome = await rollVisitWindow(database, {
      now: context.now,
      siteId: body.site_id ?? null,
    });

    return { status: 200, body: success(outcome, meta) };
  },
};

export const schedulingRoutes = [generateVisitsRoute];
