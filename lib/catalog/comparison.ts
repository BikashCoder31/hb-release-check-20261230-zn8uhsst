// A share link contains only public listing slugs. All prices, shop facts and
// availability are looked up afresh when the comparison is opened.
export const comparisonLimit = 3;

export function comparisonItems(value: unknown): string[] | null {
  const items = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(items) || items.length > comparisonLimit || new Set(items).size !== items.length ||
      items.some(item => typeof item !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,190}$/.test(item)))
    return null;
  return items;
}

export function comparisonHref(slugs: string[]) {
  const params = new URLSearchParams();
  for (const slug of slugs) params.append('item', slug);
  return slugs.length ? '/shop/compare?' + params : '/shop';
}
