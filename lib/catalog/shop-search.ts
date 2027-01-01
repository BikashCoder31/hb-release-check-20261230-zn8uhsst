import { publicList } from '../performance/runtime';
import type { SpeedOptions } from '../performance/options';
import { readControl, showControl } from '../control-centre/access';
import {
  listActiveOccasions,
  listPublicDiscoveryCategories,
} from '@/lib/db/repositories/products';
import { PublicCatalogueRequest } from '../products/public-catalogue-query';
import { currentFilterBrands } from '../products/brand-directory';
import { validBrandLabel } from '../products/brand-names';
import { materialChoices } from '../products/checked-facts';
import {
  homepageBannerCatalogue,
  readShopHomepageBanners,
} from '../homepage/banner-storefront';
import { sizeChoices } from './size-filter';
import { loadShopQueryConfig, parseShopQueryCriteria } from './shop-query';
import { readStorefrontSections } from './storefront-reads';

export type ShopSearchParams = Record<string, string | string[] | undefined>;

export function values(value: string | string[] | undefined) {
  return [
    ...new Set(
      (Array.isArray(value) ? value : value ? [value] : [])
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function filterEntries(
  params: ShopSearchParams,
  omit: readonly string[] = [],
): [string, string][] {
  const keys = [
    'q',
    'sort',
    'category',
    'occasion',
    'size',
    'brand',
    'material',
    'verifiedOrigin',
    'ready',
    'maxPrice',
    'custom.minimum_price_npr',
    'banner',
  ];
  return keys
    .filter((key) => !omit.includes(key))
    .flatMap((key) =>
      values(params[key]).map((value): [string, string] => [key, value]),
    );
}

function readMaximumPrice(raw: string | string[] | undefined) {
  if (raw === undefined || raw === '') return undefined;
  if (
    typeof raw !== 'string' ||
    !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(raw)
  )
    throw new RangeError(
      'Enter a maximum price in NPR using up to two decimal places.',
    );
  const [rupees, fraction = ''] = raw.split('.');
  const amount = Number(rupees) * 100 + Number(fraction.padEnd(2, '0'));
  if (amount > 100_000_000_000)
    throw new RangeError(
      'The maximum price is outside the supported NPR range.',
    );
  return amount;
}

// Full results, quick filters, share links and product suggestions all resolve
// against current settings and active collections on the server.
export async function resolveShopSearch(
  database: D1Database,
  rawParams: ShopSearchParams,
  speed?:SpeedOptions,
) {
  const [
    categories,
    occasions,
    formState,
    sizeFilters,
    brandFilters,
    filterDisplay,
  ] = await readStorefrontSections([
    () => publicList(database,speed,'categories',()=>listPublicDiscoveryCategories(database)),
    () => publicList(database,speed,'occasions',()=>listActiveOccasions(database)),
    () => loadShopQueryConfig(database).then(
      (config) => ({ config, unavailable: false }),
      () => ({
        config: {
          formId: 'catalog.filters',
          version: 0,
          publishedAt: 0,
          fields: [],
        },
        unavailable: true,
      }),
    ),
    () => showControl(database, 'sizeFilters'),
    () => showControl(database, 'brandFilters'),
    () => readControl(database, 'discoveryFilters').then(
      (control) =>
        control.enabled ? control.setting.rule.filterDisplay : undefined,
      () => undefined,
    ),
  ]);
  const discovery = Boolean(filterDisplay);
  const params: ShopSearchParams = {
    ...rawParams,
    material: discovery ? rawParams.material : undefined,
    verifiedOrigin:
      discovery && rawParams.verifiedOrigin === '1' ? '1' : undefined,
    size: sizeFilters ? rawParams.size : undefined,
    brand: brandFilters ? rawParams.brand : undefined,
  };
  let selectedBrands: string[] = [];
  let selectedSizes: string[] = [];
  let selectedMaterials: string[] = [];
  const verifiedOrigin = params.verifiedOrigin === '1';
  const formConfig = formState.config;
  let priceCriteria: ReturnType<typeof parseShopQueryCriteria> = {};
  let maximumPricePaisa: number | undefined;
  let queryError = formState.unavailable
    ? 'Shop filters are unavailable. Refresh the page and try again.'
    : '';
  try {
    if (!formState.unavailable)
      priceCriteria = parseShopQueryCriteria(formConfig, params);
    maximumPricePaisa = readMaximumPrice(params.maxPrice);
    selectedMaterials = materialChoices(values(params.material));
    selectedSizes = sizeChoices(values(params.size));
    const requestedBrands = values(params.brand);
    if (
      requestedBrands.length > 100 ||
      requestedBrands.some((name) => !validBrandLabel(name))
    )
      throw new RangeError('Choose up to 100 brands from the list.');
    selectedBrands = await currentFilterBrands(database, requestedBrands);
  } catch (error) {
    queryError =
      error instanceof Error ? error.message : 'Shop filters are unavailable.';
  }

  const query =
    (Array.isArray(params.q) ? params.q[0] : params.q)?.trim().slice(0, 100) ??
    '';
  const categorySet = new Set(categories.map((item) => item.slug));
  const occasionSet = new Set(occasions.map((item) => item.slug));
  const selectedCategories = values(params.category).filter((slug) =>
    categorySet.has(slug),
  );
  const selectedOccasions = values(params.occasion).filter((slug) =>
    occasionSet.has(slug),
  );
  const categoryPage =
    selectedCategories.length === 1 && !query
      ? categories.find((category) => category.slug === selectedCategories[0])
      : undefined;
  const bannerId = values(params.banner)[0]?.slice(0, 80);
  const catalogue = new PublicCatalogueRequest(database);
  const banners = await readShopHomepageBanners(
    database,
    categories,
    { categoryId: categoryPage?.id, bannerId },
    catalogue.now,
    catalogue,
  ).catch(() => []);
  const collection = bannerId ? banners[0] : undefined;
  const collectionFilters = collection
    ? homepageBannerCatalogue(collection, categories)
    : null;
  if (bannerId && !collection)
    queryError = 'This collection is no longer available.';
  const readyToDispatch = params.ready === '1';
  const maximumPriceNpr =
    maximumPricePaisa === undefined
      ? undefined
      : String(maximumPricePaisa / 100);
  const collectionCategory = collectionFilters?.categorySlugs?.[0];
  const filterValues = {
    query,
    collectionCategory,
    categorySlugs: selectedCategories,
    productIds: collectionFilters?.productIds,
    materials: selectedMaterials,
    verifiedOrigin,
    occasionSlugs: selectedOccasions,
    sizes: selectedSizes,
    brands: selectedBrands,
    minimumPricePaisa: priceCriteria.minimumPricePaisa,
    maximumPricePaisa,
    readyToDispatch,
  };
  return {
    categories,
    occasions,
    formState,
    formConfig,
    sizeFilters,
    brandFilters,
    discovery,
    filterDisplay,
    params,
    selectedMaterials,
    selectedSizes,
    selectedCategories,
    selectedOccasions,
    selectedBrands,
    verifiedOrigin,
    priceCriteria,
    maximumPricePaisa,
    maximumPriceNpr,
    queryError,
    query,
    categoryPage,
    bannerId,
    catalogue,
    banners,
    collection,
    readyToDispatch,
    filterValues,
  };
}
