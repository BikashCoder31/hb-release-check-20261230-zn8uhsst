import { readControl } from '../control-centre/access';
import { listPublishedProducts } from '../db/repositories/products';
import type { PublicCatalogueRequest } from '../products/public-catalogue-query';

export async function otherShopProducts(
  db: D1Database,
  product: { id: string; sellerId: string },
  catalogue: PublicCatalogueRequest,
) {
  const control = await readControl(
    db,
    'relatedListings',
    product.sellerId,
  ).catch(() => null);
  const limit = control?.enabled && control.setting.rule.relatedLimit;
  if (!limit) return [];
  // Request one extra row in case the current product is among the newest.
  const listings = await listPublishedProducts(
    db,
    { sellerId: product.sellerId, withPhoto: true, limit: limit + 1 },
    catalogue,
  );
  return listings
    .filter((item) => item.id !== product.id && item.primaryMediaId)
    .slice(0, limit);
}
