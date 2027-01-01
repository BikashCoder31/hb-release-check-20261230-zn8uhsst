import { requestedWidth } from './images';
import { speedOptions } from './runtime';
import { measure, metrics } from './metrics';
import { productPhotoResponse } from '../products/watermark-delivery';
import { defaultProductWatermarkPolicy } from '../products/watermark-policy';

type Photo = Parameters<typeof productPhotoResponse>[0];
// Called after publication, ownership, object-key and MIME checks in the owning route.
export async function serveDisplayPhoto(
  db: D1Database,
  request: Request,
  kind: 'Photo' | 'Banner' | 'Categories',
  input: Photo,
) {
  const width = requestedWidth(request);
  if (!width) return kind === 'Photo' ? productPhotoResponse(input) : null;
  const options = await speedOptions(db);
  if (!options.photos)
    return kind === 'Photo' ? productPhotoResponse(input) : null;
  return measure(db, options, kind, () =>
    productPhotoResponse({
      ...input,
      size: { width, quality: options.quality, refresh: options.refresh },
      stats: options.monitor ? metrics(db) : undefined,
    }),
  );
}
export function publicArtwork(
  db: D1Database,
  bucket: R2Bucket,
  request: Request,
  kind: 'Banner' | 'Categories',
  id: string,
  objectKey: string,
) {
  return serveDisplayPhoto(db, request, kind, {
    bucket,
    publicRequest: request,
    mediaId: kind + '-' + id,
    objectKey,
    mimeType: 'image/webp',
    policy: { ...defaultProductWatermarkPolicy, enabled: false },
    policyVersion: 'artwork-v1',
  });
}
