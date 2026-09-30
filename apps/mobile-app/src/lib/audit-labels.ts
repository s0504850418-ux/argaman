/**
 * The audit words (entities and actions), from `@argaman/shared-types`.
 *
 * Until round 2d this file held a copy of the web's tables; item 1.3 moved
 * the one table into shared-types — the server now matches `GET /audit-log?q=`
 * against the same Hebrew a person reads on either surface — and this file
 * re-exports it so every existing import keeps working. The phone also gains
 * the three actions its copy had fallen behind on (initial passwords and the
 * change-request resolution).
 */
export { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS } from '@argaman/shared-types';
