import { listPublishedProducts } from '../db/repositories/products';
import { productSearchHref } from './product-search';
import { resolveShopSearch, type ShopSearchParams } from './shop-search';
import type { SearchSuggestion } from './search-suggestions';

// Don't link to an unrestricted maker or category from a filtered search.
export async function filteredSuggestions(
  database: D1Database,
  params: URLSearchParams,
): Promise<SearchSuggestion[]> {
  const input: ShopSearchParams = Object.create(null);
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    input[key] = values.length === 1 ? values[0] : values;
  }
  const { filterValues, catalogue, queryError, query } =
    await resolveShopSearch(database, input);
  if (queryError || query.length < 2) return [];
  const matches = await listPublishedProducts(
    database,
    { ...filterValues, sort: 'relevance', limit: 5 },
    catalogue,
  );
  return matches.map((row) => ({
    kind: 'product',
    label:
      row.nameEn + (row.matchedColour ? ' · ' + row.matchedColour.label : ''),
    href: productSearchHref(
      row.slug,
      row.matchedColour?.id,
      row.matchedSizeOffer,
      row.matchedSizes,
    ),
    imageId: row.primaryMediaId,
  }));
}
