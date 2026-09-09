import { generationWindow } from '@argaman/business-rules';
import { asBranded } from '@argaman/shared-types';
import type { SiteId } from '@argaman/shared-types';
import { generateVisitsSchema } from '@argaman/shared-validation';
import type { GenerateVisitsInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { success } from '../http.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { generateVisitsForPlan } from '../scheduling-service.ts';
import type { GenerationOutcome } from '../scheduling-service.ts';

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

    const window = generationWindow(context.now);

    /*
     * The plan version in force today, per site.
     *
     * A version that starts next month generates nothing yet — its visits are
     * written when it takes effect, by the plan-change transaction — and a
     * closed version generates nothing at all. Selecting on the date rather
     * than on `valid_to is null` keeps a plan scheduled to begin later from
     * quietly filling the calendar now.
     */
    const plans = await database.query<{ id: string; site_id: string }>(
      `select p.id, p.site_id
         from public.site_plans p
         join public.sites s on s.id = p.site_id
        where s.deleted_at is null
          and s.status = 'active'
          and p.valid_from <= $1::date
          and (p.valid_to is null or p.valid_to > $1::date)
          and ($2::uuid is null or p.site_id = $2::uuid)
        order by p.site_id`,
      [window.from, body.site_id ?? null],
    );

    const outcomes: GenerationOutcome[] = [];

    // One transaction per site rather than one for everything: a pattern that
    // fails for one site should not roll back the schedule of every other.
    for (const plan of plans) {
      const outcome = await database.transaction((tx) =>
        generateVisitsForPlan(tx, {
          sitePlanId: plan.id,
          siteId: plan.site_id,
          now: context.now,
        }),
      );
      outcomes.push(outcome);
    }

    return {
      status: 200,
      body: success(
        {
          from: window.from,
          to: window.to,
          sites: outcomes.length,
          visits_created: outcomes.reduce((total, outcome) => total + outcome.created, 0),
          per_site: outcomes,
        },
        meta,
      ),
    };
  },
};

export const schedulingRoutes = [generateVisitsRoute];
