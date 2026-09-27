/**
 * The SQL shape of the one rule for "which version is in effect"
 * (`versions.ts` in @argaman/business-rules, release-gates round 2026-09-27).
 *
 * A version row is in effect on business date D when
 * `valid_from <= D and (valid_to is null or valid_to > D)`. Every server query
 * that picks a plan version or a contract-terms version by date builds its
 * condition here, so the predicate is written once for SQL as it is once for
 * TypeScript; an integration test (`plan-version-rule.test.ts`) runs this
 * against the database and holds it to `versionInEffectOn` day by day.
 *
 * Nothing here selects on `valid_to is null`. That row is the latest version —
 * the one a plan change supersedes — and it starts in the future for the
 * thirty days' notice every change takes.
 *
 * The alias and the date expression are always constants written in the query
 * beside the call (`'p'`, `'$2::date'`), never input; the alias is checked to
 * be a plain identifier, as `demoFilter` checks its own.
 */

function checkAlias(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) {
    throw new Error(`versions-sql: "${alias}" is not a table alias`);
  }
  return alias;
}

function checkExpression(expression: string): string {
  // A date expression is a bind parameter or a column read, never text from a
  // request; this refuses the two ways a mistake could smuggle a statement in.
  if (expression.includes(';') || expression.includes('--')) {
    throw new Error(`versions-sql: "${expression}" is not a date expression`);
  }
  return expression;
}

/** `alias` is in effect on the business date `dateExpression`. */
export function inEffectOnSql(alias: string, dateExpression: string): string {
  const a = checkAlias(alias);
  const d = checkExpression(dateExpression);
  return `(${a}.valid_from <= ${d} and (${a}.valid_to is null or ${a}.valid_to > ${d}))`;
}

/**
 * `alias` is in effect on some day of `[fromExpression, toExpression]`, both
 * inclusive — the same rule asked of a range (`isInEffectDuring`).
 */
export function inEffectDuringSql(
  alias: string,
  fromExpression: string,
  toExpression: string,
): string {
  const a = checkAlias(alias);
  const from = checkExpression(fromExpression);
  const to = checkExpression(toExpression);
  return `(${a}.valid_from <= ${to} and (${a}.valid_to is null or ${a}.valid_to > ${from}))`;
}

/**
 * The business date of an instant column, in SQL — the Asia/Jerusalem calendar
 * day, never the UTC one (the session runs in UTC).
 */
export function businessDateSql(instantExpression: string): string {
  return `(${checkExpression(instantExpression)} at time zone 'Asia/Jerusalem')::date`;
}
