import { z } from 'zod';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import { success } from '../http.ts';
import { DISPLAY_AS_HEADER, loadDisplayTarget } from '../impersonation.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Entering and leaving display mode (finding 20, owner approval 2026-10-01).
 *
 * Neither endpoint grants anything: the mode itself is the `X-Display-As`
 * header the router honours only for an authenticated owner
 * (impersonation.ts), and it dies with the owner's own session. These two
 * exist so entering and leaving are validated and audited, and so the
 * client receives the exact header value and the displayed user's name from
 * the server rather than composing them itself.
 */

const displayTargetSchema = z.object({
  user_type: z.enum(['employee', 'customer_user']),
  user_id: z.string().uuid(),
});

type DisplayTargetInput = z.infer<typeof displayTargetSchema>;

export const startImpersonationRoute: RouteDefinition<DisplayTargetInput, never> = {
  method: 'POST',
  pattern: '/impersonation/start',
  bodySchema: displayTargetSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'impersonation',
      action: 'create',
    });

    const target = await loadDisplayTarget(database, { kind: body.user_type, id: body.user_id });

    await writeAuditEntry(database, context, {
      action: AUDIT_ACTIONS.IMPERSONATION_STARTED,
      entityType: body.user_type === 'employee' ? 'employees' : 'customer_users',
      entityId: body.user_id,
      newValue: { displayed_name: target.fullName, displayed_role: target.role },
    });

    return {
      status: 200,
      body: success(
        {
          header: DISPLAY_AS_HEADER,
          value: `${target.kind}:${target.id}`,
          displayed_user: {
            user_type: target.kind,
            id: target.id,
            full_name: target.fullName,
            role: target.role,
            is_demo: target.isDemo,
          },
        },
        meta,
      ),
    };
  },
};

export const stopImpersonationRoute: RouteDefinition<DisplayTargetInput, never> = {
  method: 'POST',
  pattern: '/impersonation/stop',
  bodySchema: displayTargetSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    /*
     * The stop may arrive with the display header still on — the client
     * sends it as it leaves. With the header, the router has already proven
     * the REAL caller is the owner (nobody else gets a display context),
     * and the audit override names them; without it, the caller must be the
     * owner here. Either way leaving is never blocked harder than entering.
     */
    if (context.impersonation === undefined) {
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'impersonation',
        action: 'create',
      });
    }

    await writeAuditEntry(database, context, {
      action: AUDIT_ACTIONS.IMPERSONATION_ENDED,
      entityType: body.user_type === 'employee' ? 'employees' : 'customer_users',
      entityId: body.user_id,
      newValue: {},
    });

    return { status: 200, body: success({ ended: true }, meta) };
  },
};

export const impersonationRoutes = [startImpersonationRoute, stopImpersonationRoute];
