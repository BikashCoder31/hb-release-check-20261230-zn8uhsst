import type { ComparisonProduct } from './public-comparison';

export type Priority = 'price' | 'time';

// Start with a purchasable option. The displayed starting price may belong
// to a sold-out variant, and preparation time is not a delivery promise.
export function bestChoices(
  products: ComparisonProduct[],
  priority: Priority,
  budget: string,
) {
  if (budget && !/^\d{1,8}$/.test(budget)) return null;
  const cap = budget ? Number(budget) * 100 : Infinity;
  const choices = products.flatMap((product) => {
    if (!product.orderable) return [];
    const offer = product.options
      .filter((o) => o.available)
      .sort((a, b) => a.price - b.price)[0];
    const price = product.options.length ? offer?.price : product.price;
    if (
      price == null ||
      !Number.isSafeInteger(price) ||
      price <= 0 ||
      price > cap
    )
      return [];
    const days = product.preparationDays;
    if (priority === 'time' && (!Number.isSafeInteger(days) || days < 0))
      return [];
    const query = offer ? '?' + new URLSearchParams({ offer: offer.id }) : '';
    return [
      {
        name: product.name,
        variant: offer?.name,
        price,
        days,
        availability: product.availability,
        href: '/products/' + encodeURIComponent(product.slug) + query,
      },
    ];
  });
  const best = Math.min(
    ...choices.map((c) => (priority === 'price' ? c.price : c.days)),
  );
  return choices.filter(
    (c) => (priority === 'price' ? c.price : c.days) === best,
  );
}
