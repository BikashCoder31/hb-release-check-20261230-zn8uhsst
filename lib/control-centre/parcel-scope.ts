import { offerGuard } from '../products/offer-support';
import type { Rule } from './features';
import { activeStepCategories, type PackingScope } from './packing';

// Use the current category for the ordered product. Already accepted instructions
// survive a category being hidden from the shop. New choices use the active list.
export async function parcelScope(
  db: D1Database,
  order: string,
  seller: string,
  rule?: Rule,
) {
  const steps = rule?.extraSteps ?? [];
  // Keep illustrations out of the seller's signed-off steps and receipt.
  const guidance = rule?.packingExamples
    ? { packingExamples: rule.packingExamples }
    : {};
  if (!rule || !activeStepCategories(rule).length)
    return {
      scope: { steps, items: [], ...guidance } as PackingScope,
      guards: () => [],
    };
  const source =
    ' FROM order_items i LEFT JOIN products p ON p.id=i.product_id AND p.seller_id=i.seller_id WHERE i.order_id=? AND i.seller_id=?';
  const { results: items } = await db
    .prepare('SELECT i.id,p.category_id AS category' + source)
    .bind(order, seller)
    .all<PackingScope['items'][number]>();
  return {
    scope: { steps, items, ...guidance },
    guards: () => {
      const checks = offerGuard(db, '(SELECT COUNT(*)' + source + ')=?', [
        order,
        seller,
        items.length,
      ]);
      for (let offset = 0; offset < items.length; offset += 32) {
        const group = items.slice(offset, offset + 32);
        const predicate = group
          .map(() => "(i.id=? AND HEX(COALESCE(p.category_id,''))=HEX(?))")
          .join(' OR ');
        checks.push(
          ...offerGuard(
            db,
            '(SELECT COUNT(*)' + source + ' AND (' + predicate + '))=?',
            [
              order,
              seller,
              ...group.flatMap((row) => [row.id, row.category ?? '']),
              group.length,
            ],
          ),
        );
      }
      return checks;
    },
  };
}
