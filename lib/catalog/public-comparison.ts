import { displayWindows } from '../returns/purchase-windows';
import { showControl } from '../control-centre/access';
import { getPublishedProductBySlug } from '../db/repositories/products';
import { phaseOneMarketplacePolicy } from '../marketplace/policy';
import { buyerPreparationLabel } from '../products/guided-product-details';
import { PublicCatalogueRequest } from '../products/public-catalogue-query';
import { productReturnDisclosure } from '../returns/presentation';
import { comparisonItems } from './comparison';
import { listingOrderBlock } from './order-availability';

export async function publicComparison(db: D1Database, item: unknown) {
  if (!await showControl(db, 'productCompare')) return { status: 'disabled' as const };
  const slugs = comparisonItems(item ?? []);
  if (!slugs) return { status: 'invalid' as const };
  const catalogue = new PublicCatalogueRequest(db);
  const results = await Promise.all(slugs.map(slug => getPublishedProductBySlug(db, slug, catalogue)));
  // Never substitute a buyer-specific offer or the less restrictive unavailable-product lookup.
  const visible = results.filter(product => product !== null);
  const ordersOpen = await showControl(db, 'orders');
  const policy = { ...phaseOneMarketplacePolicy.value.returns, ...await displayWindows(db) };
  const products = [...new Map(visible.map(product => [product.id, product])).values()].map(product => {
    const blocked = listingOrderBlock(product, ordersOpen);
    const orderable = !blocked;
    const availability = blocked ?? buyerPreparationLabel(Boolean(product.madeToOrder), product.preparationDays);
    const returns = productReturnDisclosure(Boolean(product.returnEligible), product.returnConditions,
      policy);
    return {
      orderable, preparationDays:product.preparationDays,
      slug: product.slug, name: product.nameEn, image: product.primaryMediaId,
      price: product.pricePaisa, original: product.compareAtPricePaisa, from: product.priceFrom,
      shop: product.makerName ?? product.tradingName, sellerId: product.sellerId,
      managed: product.participationRoute === 'managed_maker',
      issuer: product.participationRoute === 'managed_maker' ? product.legalSellerName : null,
      materials: product.materials, origin: product.originDisclosure, availability, returns,
      size: product.size, colour: product.colour,
      options: product.offerSet?.offers.map(offer => ({
        id: offer.id, name: offer.selection.map(part => part.value).join(' · '),
        price: offer.pricePaisa, original: offer.compareAtPricePaisa,
        available: orderable && offer.orderable,
      })) ?? [],
    };
  });
  const helper=products.length>1 && await showControl(db,'helpChoose');
  // A scheduled change can become effective during catalogue reads.
  if (!await showControl(db, 'productCompare')) return { status: 'disabled' as const };
  return { status: 'ready' as const, helper, products, missing: products.length !== slugs.length };
}

export type ComparisonProduct = Extract<Awaited<ReturnType<typeof publicComparison>>, {status: 'ready'}>['products'][number];
