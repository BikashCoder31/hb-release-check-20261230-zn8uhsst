export const widths = [160, 400, 800, 1200, 1800] as const;
export type DisplaySize = { width: number; quality: number; refresh: number };
export function validSize(size: DisplaySize) {
  return (
    !!size &&
    widths.some((w) => size.width === w) &&
    Number.isInteger(size.quality) &&
    size.quality >= 65 &&
    size.quality <= 90 &&
    Number.isSafeInteger(size.refresh) &&
    size.refresh >= 0 &&
    size.refresh <= 2147483647
  );
}
export function requestedWidth(request: Request) {
  const query = new URL(request.url).searchParams;
  if (query.has('zoom') || query.getAll('w').length !== 1) return;
  return widths.find((w) => String(w) === query.get('w'));
}
export function displaySources(
  src: string,
  kind: 'thumbnail' | 'card' | 'gallery' | 'banner',
) {
  if (
    !/^\/api\/(product-media|categories\/image|occasions\/image|homepage\/hero-media)\/[a-zA-Z0-9_-]+$/.test(
      src,
    )
  )
    return undefined;
  const sizes =
    kind === 'thumbnail'
      ? [160, 400]
      : kind === 'card'
        ? [400, 800]
        : kind === 'gallery'
          ? [400, 800, 1200, 1800]
          : [800, 1200, 1800];
  return sizes.map((w) => src + '?w=' + w + ' ' + w + 'w').join(', ');
}
