import type { DisplaySize } from '../performance/images';
import { createHash } from 'node:crypto';
import { readBoundedBody } from '../http/bounded-body';
import { browserImageHeaders, imageUnchanged, isStorefrontImageRequest } from '../media/browser-image';
import {
  renderDeliveryWatermark,
  maximumProductWatermarkBytes,
  productWatermarkRendererVersion,
} from './watermark';
import {
  validateProductWatermarkPolicy,
  type ProductWatermarkPolicy,
} from './watermark-policy';
import { createImageWorkQueue } from './image-work-queue';

// workerd binds I/O promises to the fetch event that created them. Its native
// decoder bridge admits cold deliveries; a cache hit stays in this request.
const requestScoped = 'WebSocketPair' in globalThis;
const deliveryQueue = requestScoped
  ? <T>(work: () => Promise<T>) => work()
  : createImageWorkQueue(2, 64);
type Delivery = { bytes: Uint8Array; etag: string };
const inFlight = requestScoped ? undefined : new WeakMap<
  R2Bucket,
  Map<string, Promise<Delivery | null>>
>();

export const productPhotoHeaders = Object.freeze({
  'Content-Type': 'image/webp',
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
});
export function productPhotoUnavailable(): Response {
  return Response.json(
    { error: 'Product image processing is unavailable. Try again shortly.' },
    {
      status: 503,
      headers: {
        'Cache-Control': 'no-store',
        'Retry-After': '30',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}
// Called only after the product route has checked eligibility or seller/staff ownership.
// Derived objects remain private and cannot bypass that check on cache hits.
export async function productPhotoResponse(options: {
  bucket: R2Bucket;
  publicRequest?: Request;
  mediaId: string;
  objectKey: string;
  mimeType: string;
  policy: ProductWatermarkPolicy;
  policyVersion: string;
  size?: DisplaySize;
  stats?: {hits:number; made:number};
  canStore?:()=>Promise<boolean>;
}): Promise<Response> {
  try {
    const policy = validateProductWatermarkPolicy(options.policy);
    let jobs = inFlight?.get(options.bucket);
    if (!jobs) {
      jobs = new Map();
      inFlight?.set(options.bucket, jobs);
    }
    const requestKey = JSON.stringify([
      options.objectKey,
      options.mediaId,
      options.mimeType,
      policy,
      options.policyVersion,
      ...(options.size ? [options.size] : []),
    ]);
    const request = options.publicRequest && isStorefrontImageRequest(options.publicRequest)
      ? options.publicRequest : undefined;
    // Validate the rendered version, not just the original. A watermark
    // change invalidates browser copies even when the upload is unchanged.
    const photoTag = (source: string) =>
      'W/"' + createHash('sha256').update(JSON.stringify([source, requestKey, productWatermarkRendererVersion])).digest('hex') + '"';
    // Strong source metadata lets a warm hit skip decoding or reading the original.
    // Never use a weak size/mtime validator to select a derivative.
    const renditionKey=(source:string)=>'private/product-watermarks/'+encodeURIComponent(options.mediaId)+'/'+
      createHash('sha256').update(photoTag(source)).digest('hex')+'.webp';
    if ((options.size || request?.headers.has('If-None-Match')) && typeof options.bucket.head === 'function') {
      const current = await options.bucket.head(options.objectKey);
      if (current && current.size <= maximumProductWatermarkBytes && current.httpEtag?.startsWith('"')) {
        const unchanged = request && imageUnchanged(request, photoTag(current.httpEtag));
        if (unchanged) return unchanged;
        if(options.size){
          const hit=await options.bucket.get(renditionKey(current.httpEtag));
          if(hit && hit.size>0 && hit.size<=maximumProductWatermarkBytes){
            if(options.stats)options.stats.hits++;
            return new Response(hit.body,{headers:{...productPhotoHeaders,...(request?browserImageHeaders(photoTag(current.httpEtag)):{})}});
          }
          if(hit)await hit.body.cancel();
        }
      }
    }
    let job = jobs.get(requestKey);
    if (!job) {
      job = deliveryQueue(async () => {
        const original = await options.bucket.get(options.objectKey);
        if (!original) return null;
        if (original.size > maximumProductWatermarkBytes)
          throw new Error('Original exceeds image limit.');
        const bytes = await readBoundedBody(
          new Request('http://internal.invalid/photo', {
            method: 'POST',
            body: original.body,
            duplex: 'half',
          } as RequestInit),
          maximumProductWatermarkBytes,
        );
        const hash = createHash('sha256')
          .update(bytes)
          .update(
            JSON.stringify([
              productWatermarkRendererVersion,
              options.mimeType,
              policy,
              options.policyVersion,
              ...(options.size?[options.size]:[]),
            ]),
          )
          .digest('hex');
        const key = options.size && original.httpEtag?.startsWith('"') ? renditionKey(original.httpEtag) :
          'private/product-watermarks/' +
          encodeURIComponent(options.mediaId) +
          '/' +
          hash +
          '.webp';
        const etag = photoTag(original.httpEtag?.startsWith('"') ? original.httpEtag : hash);
        const cached = await options.bucket.get(key);
        if (cached) {
          if(options.stats)options.stats.hits++;
          const derivative = await readBoundedBody(
            new Request('http://internal.invalid/derivative', {
              method: 'POST',
              body: cached.body,
              duplex: 'half',
            } as RequestInit),
            maximumProductWatermarkBytes,
          );
          return { bytes: derivative, etag };
        }
        const rendered = await renderDeliveryWatermark(
          bytes,
          options.mimeType,
          policy,
          options.size,
        );
        if(options.canStore && !await options.canStore())return null;
        await options.bucket.put(key, rendered.bytes, {
          httpMetadata: { contentType: rendered.mimeType },
          customMetadata: {
            purpose: 'product-watermark',
            mediaId: options.mediaId,
            renderer: productWatermarkRendererVersion,
          },
        });
        if(options.stats)options.stats.made++;
        return { bytes: rendered.bytes, etag };
      });
      jobs.set(requestKey, job);
      // Remove successes and failures, without creating an unhandled rejected promise.
      void job.then(
        () => jobs.delete(requestKey),
        () => jobs.delete(requestKey),
      );
    }
    const delivery = await job;
    if (!delivery)
      return Response.json(
        { error: 'Image not found.' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    const { bytes, etag } = delivery;
    if (request) {
      const unchanged = imageUnchanged(request, etag);
      if (unchanged) return unchanged;
      return new Response(bytes as BodyInit, { headers: { ...productPhotoHeaders, ...browserImageHeaders(etag) } });
    }
    return new Response(bytes as BodyInit, { headers: productPhotoHeaders });
  } catch {
    return productPhotoUnavailable();
  }
}
