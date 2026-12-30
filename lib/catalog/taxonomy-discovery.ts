import {
  listActiveOccasions,
  listPublicDiscoveryCategories,
  type CategoryRow,
  type OccasionRow,
} from '@/lib/db/repositories/products';
import { publicProductVisibility } from '@/lib/products/eligibility';
import { publicCatalogueQuery } from '@/lib/products/public-catalogue-query';
import { hasOccasionImageStorage, taxonomyPlaceholderSql } from './taxonomy-image-storage';

export type DiscoveryCategory = CategoryRow & { productCount?: number };
export type { OccasionGroup } from './gift-seasons';
import { arrangeOccasions, hasDiscoveryStorage } from './gift-seasons';

export async function readDiscoveryCategories(db: D1Database): Promise<readonly DiscoveryCategory[]> {
  const [entries, hasStorage] = await Promise.all([listPublicDiscoveryCategories(db), hasDiscoveryStorage(db)]);
  if (!hasStorage || !entries.length) return entries;
  const { results } = await db.prepare(`
    SELECT products.category_id AS categoryId, COUNT(*) AS count
    FROM products WHERE ${publicProductVisibility()}
    GROUP BY products.category_id
  `).all<{ categoryId: string; count: number }>();
  const counts = new Map(results.map(row => [row.categoryId, Number(row.count)]));
  return entries.map(entry => ({ ...entry, productCount: counts.get(entry.id) ?? 0 }));
}

async function readBudgetCaps(db: D1Database, now: number) {
  const catalogue = await publicCatalogueQuery(db, now);
  // DISTINCT prevents MariaDB from merging the price query into NTILE. Keep equal-priced products separate by ID.
  const { results } = await db.prepare(`
    ${catalogue.withClause}, public_prices AS (
      SELECT DISTINCT products.id AS product_key, ${catalogue.price()} AS price
      FROM products WHERE ${publicProductVisibility('products', now)}
    ), price_bands AS (
      SELECT price, NTILE(4) OVER (ORDER BY price) AS band
      FROM public_prices WHERE price > 0 AND price <= 100000000000
    )
    SELECT MAX(price) AS price FROM price_bands GROUP BY band ORDER BY band
  `).all<{ price: number }>();
  return [...new Set(results.map(row => Number(row.price)))];
}

async function listPublicDiscoveryOccasions(db: D1Database): Promise<readonly OccasionRow[]> {
  if (!await hasOccasionImageStorage(db)) return listActiveOccasions(db);
  const { results } = await db.prepare(`
    SELECT o.id,o.slug,o.name_en AS nameEn,o.name_ne AS nameNe,a.media_id AS imageId,
      ${taxonomyPlaceholderSql('occasion', 'a.media_id')} AS imageIsPlaceholder
    FROM occasions o LEFT JOIN occasion_image_assignments a ON a.occasion_id=o.id
    WHERE o.is_active=1 ORDER BY o.sort_order,o.name_en
  `).all<OccasionRow>();
  return results;
}

export async function readDiscoveryOccasions(db: D1Database, now = Date.now()) {
  const [entries, priceCaps] = await Promise.all([
    listPublicDiscoveryOccasions(db), readBudgetCaps(db, now),
  ]);
  const { groups, inSeason } = await arrangeOccasions(db, entries, now);
  return { entries, groups, featured: inSeason[0] ?? null, priceCaps };
}
