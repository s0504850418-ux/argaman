import type { ApiErrorCode } from '@argaman/shared-types';

/**
 * What a business rule returns.
 *
 * Rules never throw and never touch I/O: they answer a question and name the
 * stable error code the API layer should surface if the answer is no. That
 * keeps this package usable from three places that could not otherwise share
 * code — the Edge Functions, the Admin web forms, and the technician app's
 * offline queue, which has to reach the same verdict with no server in reach.
 */
export type RuleResult =
  { ok: true } | { ok: false; code: ApiErrorCode; message: string; field?: string };

export const RULE_OK: RuleResult = { ok: true };

export function ruleFailure(code: ApiErrorCode, message: string, field?: string): RuleResult {
  return field === undefined ? { ok: false, code, message } : { ok: false, code, message, field };
}

export function isRuleFailure(
  result: RuleResult,
): result is { ok: false; code: ApiErrorCode; message: string; field?: string } {
  return !result.ok;
}

/** Returns the first failure, or ok when every rule passed. */
export function firstFailure(...results: readonly RuleResult[]): RuleResult {
  for (const result of results) {
    if (!result.ok) return result;
  }
  return RULE_OK;
}
