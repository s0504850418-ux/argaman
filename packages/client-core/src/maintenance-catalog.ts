/**
 * How a maintenance tier reads on screen (DECISIONS.md §36), the same on the
 * web and in the app: "עד 5 פריטים, עד 3 תיקונים מכל אחד · שווה שעה אחת
 * משעות המסלול החודשי".
 */
export function maintenanceTierSummary(tier: {
  max_items: number | null;
  max_repairs_per_item: number | null;
  quota_hours: string;
}): string {
  const parts: string[] = [];
  if (tier.max_items === 1) parts.push('פריט אחד בלבד');
  else if (tier.max_items !== null) parts.push(`עד ${String(tier.max_items)} פריטים`);
  if (tier.max_repairs_per_item !== null) {
    parts.push(`עד ${String(tier.max_repairs_per_item)} תיקונים מכל אחד`);
  }
  const hours = tier.quota_hours === '1.00' ? 'שעה אחת' : `${tier.quota_hours} שעות`;
  const worth = `שווה ${hours} משעות המסלול החודשי`;
  return parts.length === 0 ? worth : `${parts.join(', ')} · ${worth}`;
}
