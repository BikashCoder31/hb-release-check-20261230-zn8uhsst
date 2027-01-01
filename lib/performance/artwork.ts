import registry from './artwork.json';
const variants: Record<string, Record<string, string>> = registry;
const publicFiles = new Set(
  Object.values(variants).flatMap((group) => Object.values(group)),
);
export function siteArtwork(source: string, width: number) {
  return variants[source]?.[width] ?? source;
}
export function isSiteArtwork(request: Request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const url = new URL(request.url);
  return !url.search && publicFiles.has(url.pathname);
}
// Only the explicit content-addressed built-in file list can be shared.
export function artworkHeaders(edge: boolean) {
  return {
    'Cache-Control':
      (edge ? 'public' : 'private') + ', max-age=31536000, immutable',
    'CDN-Cache-Control': edge ? 'public, s-maxage=86400' : 'no-store',
  };
}
