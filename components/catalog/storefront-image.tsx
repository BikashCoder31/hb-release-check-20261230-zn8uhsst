import { displaySources } from '@/lib/performance/images';

// Keep each image in its own layout frame. All candidates pass through
// the same route as the original, including its visibility and watermark rules.
export function storefrontPhoto(
  src: string,
  purpose: Parameters<typeof displaySources>[1],
) {
  return {
    src,
    srcSet: displaySources(src, purpose),
    decoding: 'async' as const,
  };
}
