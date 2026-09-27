import { businessDate, nextVersionAfter, periodOfRow } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { SiteId } from '@argaman/shared-types';
import {
  createContractTermsSchema,
  sosArrivalCommitmentQuerySchema,
} from '@argaman/shared-validation';
import type {
  CreateContractTermsInput,
  SosArrivalCommitmentQuery,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import {
  contractTermsInForce,
  listContractTerms,
  loadContractTerms,
  serialiseContractTerms,
  serialiseServiceWindow,
  sosCommitmentForSite,
} from '../contract-terms.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * A site's contract terms: the weekly service window, night coverage and the
 * agreed SOS rate (DECISIONS.md section 37, 2026-09-27).
 *
 * Management only, read and written — the matrix row `site_contract_terms`
 * (R, C), the one row the owner's decision adds. The office keeps creating
 * plan versions under `site_plans` (C), unchanged: "two entities, two
 * permissions".
 *
 * Versioned like plans: a new version closes the one in force, and a version
 * is never edited (the database refuses it). An emergency call records the
 * version it was opened under, so new terms never reach back into a call.
 */

export const listContractTermsRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sites/:id/contract-terms',
  handle: async ({ context, database, params, meta }) => {
    const site = await loadSite(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_contract_terms',
      action: 'read',
      siteId: asBranded<SiteId>(site.id),
    });

    // One business date for the whole answer, so `current`, `upcoming` and
    // each version's `status` cannot straddle midnight.
    const today = businessDate(context.now);
    const current = await contractTermsInForce(database, site.id, today);
    const versions = await listContractTerms(database, site.id);
    const upcoming = nextVersionAfter(versions, today, periodOfRow);

    return {
      status: 200,
      body: success(
        {
          site_id: site.id,
          business_date: today,
          current: current === null ? null : serialiseContractTerms(current, today),
          // Agreed and not yet in effect: announced beside the terms in force.
          upcoming: upcoming === null ? null : serialiseContractTerms(upcoming, today),
          versions: versions.map((version) => serialiseContractTerms(version, today)),
        },
        meta,
      ),
    };
  },
};

export const createContractTermsRoute: RouteDefinition<CreateContractTermsInput, never> = {
  method: 'POST',
  pattern: '/sites/:id/contract-terms',
  bodySchema: createContractTermsSchema,
  idempotent: true,
  handle: async ({ context, database, params, body, meta }) => {
    const site = await loadSite(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_contract_terms',
      action: 'create',
      siteId: asBranded<SiteId>(site.id),
    });
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'רק ההנהלה קובעת תנאי חוזה.');
    }
    const employeeId = context.actor.employeeId;

    const created = await database.transaction(async (tx) => {
      // One writer per site at a time: two versions opened at once would race
      // on which one closes the other.
      await tx.query(`select id from public.sites where id = $1 for update`, [site.id]);

      const later = await tx.query<{ valid_from: string }>(
        `select valid_from::text as valid_from from public.site_contract_terms
          where site_id = $1 and valid_from >= $2::date
          order by valid_from desc limit 1`,
        [site.id, body.valid_from],
      );
      if (later[0] !== undefined) {
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          `כבר קיימת גרסת תנאים שמתחילה ב-${later[0].valid_from}. גרסה חדשה חייבת להתחיל אחרי הגרסה האחרונה.`,
          { field: 'valid_from' },
        );
      }

      const open = await tx.query<{ id: string }>(
        `update public.site_contract_terms
            set valid_to = $2::date, change_reason = coalesce($3, change_reason)
          where site_id = $1 and (valid_to is null or valid_to > $2::date)
          returning id`,
        [site.id, body.valid_from, body.change_reason],
      );

      const rows = await tx.query<{ id: string }>(
        `insert into public.site_contract_terms
           (site_id, service_schedule, night_coverage, agreed_sos_rate, notes, valid_from,
            change_reason, created_by_employee_id)
         values ($1, $2::jsonb, $3, $4::numeric, $5, $6::date, $7, $8)
         returning id`,
        [
          site.id,
          body.service_schedule === null ? null : JSON.stringify(body.service_schedule),
          body.night_coverage,
          body.agreed_sos_rate,
          body.notes,
          body.valid_from,
          body.change_reason,
          employeeId,
        ],
      );
      const id = rows[0]!.id;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.CONTRACT_TERMS_CREATED,
        entityType: 'site_contract_terms',
        entityId: id,
        siteId: asBranded<SiteId>(site.id),
        previousValue: open[0] === undefined ? null : { closed_version_id: open[0].id },
        newValue: {
          service_schedule: body.service_schedule,
          night_coverage: body.night_coverage,
          agreed_sos_rate: body.agreed_sos_rate,
          valid_from: body.valid_from,
        },
      });

      return loadContractTerms(tx, id);
    });

    return {
      status: 201,
      body: success(serialiseContractTerms(created!, businessDate(context.now)), meta),
    };
  },
};

/**
 * The commitment a call opened now would get, shown **before** it is sent
 * (DECISIONS.md section 38, owner's part B.5): the date and hour the three
 * hours start and end, and whether the call falls outside the site's window.
 *
 * Authorized as opening a call is: `sos_requests` (C) for the customer on a
 * site they reach, (create_on_behalf) for the office. It returns the window,
 * never the agreed rate or the contract's notes.
 */
export const sosArrivalCommitmentRoute: RouteDefinition<never, SosArrivalCommitmentQuery> = {
  method: 'GET',
  pattern: '/sos/arrival-commitment',
  querySchema: sosArrivalCommitmentQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    const site = await loadSite(database, query.site_id);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: context.actor.kind === 'employee' ? 'create_on_behalf' : 'create',
      siteId: asBranded<SiteId>(site.id),
    });

    const { window, commitment } = await sosCommitmentForSite(database, site.id, context.now);
    // What the emergency may be, from the catalog: offered on the same screen, so
    // the person opening a call can name it (optional). Part of opening a call,
    // so it is authorized with it rather than under the catalog row.
    const reasons = await database.query<{ id: string; name: string }>(
      `select id, name from public.sos_trigger_reasons where is_active order by sort_order, name`,
    );

    return {
      status: 200,
      body: success(
        {
          site_id: site.id,
          opened_at: toIsoString(context.now),
          commitment_starts_at: toIsoString(commitment.commitmentStart),
          arrival_target_at: toIsoString(commitment.arrivalTarget),
          opened_inside_window: commitment.openedInsideWindow,
          window: serialiseServiceWindow(window),
          reasons,
        },
        meta,
      ),
    };
  },
};

export const contractTermsRoutes = [
  listContractTermsRoute,
  createContractTermsRoute,
  sosArrivalCommitmentRoute,
];
