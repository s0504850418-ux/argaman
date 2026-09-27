import type { RequestContext } from '@argaman/shared-types';

/**
 * Demonstration data, filtered by the viewer's switch (DECISIONS.md section
 * 43, owner decision 0.7): "הדגל מסמן ומסנן, לא מוחק".
 *
 * Returns the SQL condition that leaves demonstration rows out — " and not
 * <alias>.is_demo" — when the viewer turned "הצג נתוני הדגמה" off, and nothing
 * otherwise. The alias is always a constant written in the query beside it,
 * never input, and is checked to be a plain identifier; the only variable is
 * a boolean the server itself holds, so nothing a caller sends is ever
 * interpolated.
 */
export function demoFilter(context: Pick<RequestContext, 'showDemoData'>, alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) {
    throw new Error(`demoFilter: "${alias}" is not a table alias`);
  }
  return context.showDemoData === false ? ` and not ${alias}.is_demo` : '';
}
