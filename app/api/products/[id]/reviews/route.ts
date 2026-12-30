import { ReviewRewardError } from '@/lib/incentives/review-rewards';
import { parseReviewTags, invalidTags, tagsPaused, type ReviewTag } from '@/lib/reviews/tags';
import { deliveredReviewSql } from '@/lib/reviews/eligibility';
import { readControl } from '@/lib/control-centre/access';
import {CustomerScopeError} from '@/lib/auth/customer-scope';
import {requireCustomerIntentApi} from '@/lib/auth/customer-intent';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { sanitizeReviewPhoto, InvalidReviewPhotoError } from '@/lib/reviews/sanitize-photo';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { env } from 'cloudflare:workers';

import {
  CustomerAuthorizationError,
} from '@/lib/auth/customer';
import { requireDatabase, requireMediaBucket } from '@/lib/db/d1';
import {
  maximumReviewBytes,
  readReviewForm,
  validateReviewPhotos,
} from '@/lib/reviews/uploads';
import type { ReviewPhotoInput } from '@/lib/db/repositories/customers';
import {
  createProductReview,
  CustomerDataConflictError,
  productReviewRequestStatus,
  validateReviewFormSubmission,
} from '@/lib/db/repositories/customers';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { consumeAuthenticatedPublicRateLimit as consumeRequestRateLimit, rateLimitJson } from '@/lib/http/rate-limit';
import { FormRuntimeError } from '@/lib/forms/runtime';
import { FormValidationError } from '@/lib/forms/validation';

export const dynamic = 'force-dynamic';

async function digestReviewRequest(body: { orderItemId: string; rating: number; title: string; body: string; reviewTags: ReviewTag[]; tagConfirmation?: string; rewardOffer?: string }, files: readonly File[]): Promise<string> {
  const photos = await Promise.all(files.map(async (file) => {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }));
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({
    orderItemId: body.orderItemId, rating: body.rating, title: body.title.trim(), body: body.body.trim(), photos,
    ...(body.reviewTags.length ? { reviewTags: body.reviewTags } : {}),
    ...(body.tagConfirmation ? { tagConfirmation: body.tagConfirmation } : {}),
    ...(body.rewardOffer ? { rewardOffer: body.rewardOffer } : {}),
  })));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const uploaded: string[] = [];
  const bindings = env as unknown as { DB?: D1Database; MEDIA?: R2Bucket };
  async function cleanUnattached() {
    if (!uploaded.length) return;
    for (const key of uploaded) {
      try {
        if (
          !(await requireDatabase(bindings)
            .prepare('SELECT id FROM review_photos WHERE object_key=?')
            .bind(key)
            .first())
        )
          await requireMediaBucket(bindings).delete(key);
      } catch {
        /* Preserve referenced photos if database state cannot be checked. */
      }
    }
  }
  if (!isTrustedMutationRequest(request))
    return Response.json(
      { error: 'Cross-site requests are not allowed.' },
      { status: 403 },
    );
  try {
    const [customer, { id }] = await Promise.all([
      requireCustomerIntentApi(request),
      params,
    ]);
    const database = requireDatabase(env as unknown as { DB?: D1Database });
    const rateLimit = await consumeRequestRateLimit(database, request, {
      scope: `product-review:${customer.userId}`,
      limit: 10,
      windowMs: 60 * 60_000,
    });
    if (!rateLimit.allowed) return rateLimitJson(rateLimit);
    if (Number(request.headers.get('content-length') ?? 0) > maximumReviewBytes)
      return Response.json(
        { error: 'Review photos are too large.' },
        { status: 413 },
      );
    const multipart = request.headers
      .get('content-type')
      ?.startsWith('multipart/form-data');
    let files: File[] = [];
    let raw: unknown;
    if (multipart) {
      const form = await readReviewForm(request);
      for (const key of ['orderItemId', 'rating', 'title', 'body', 'idempotencyKey', 'formVersion', 'customAnswers']) {
        if ((key === 'title' || key === 'body') && !form.has(key)) continue;
        if (form.getAll(key).length !== 1) return Response.json({ error: 'Review fields must appear exactly once.' }, { status: 400 });
      }
      files = form
        .getAll('photos')
        .filter((v): v is File => v instanceof File && v.size > 0);
      raw = Object.fromEntries(
        ['orderItemId', 'rating', 'title', 'body', 'idempotencyKey', 'formVersion'].map(
          (k) => [k, form.get(k) ?? ''],
        ),
      );
      if (form.getAll('rewardOffer').length>1) return Response.json({error:'Choose the offer once.'},{status:400});
      if (form.has('rewardOffer')) (raw as Record<string, unknown>).rewardOffer = form.get('rewardOffer');
      (raw as Record<string, unknown>).reviewTags = form.getAll('reviewTags');
      if (form.getAll('tagConfirmation').length > 1) return Response.json({error:invalidTags},{status:400});
      if (form.has('tagConfirmation')) (raw as Record<string, unknown>).tagConfirmation = form.get('tagConfirmation');
      const customAnswers = form.get('customAnswers');
      if (typeof customAnswers !== 'string') return Response.json({ error: 'Invalid review answers.' }, { status: 400 });
      (raw as Record<string, unknown>).customAnswers = JSON.parse(customAnswers);
    } else {
      raw = await readBoundedJsonObject(request) as unknown;
    }
    const body = raw as {
      orderItemId?: string;
      rating?: unknown;
      reviewTags?: unknown;
      tagConfirmation?: string;
      rewardOffer?: string;
      title?: string;
      body?: string;
      idempotencyKey?: string;
      formVersion?: number | string;
      customAnswers?: unknown;
    } | null;
    if (
      typeof body?.orderItemId !== 'string' ||
      typeof body.idempotencyKey !== 'string' ||
      (body.rewardOffer !== undefined && (typeof body.rewardOffer!=='string' || !body.rewardOffer || body.rewardOffer.length>512)) ||
      !body.orderItemId ||
      !body.idempotencyKey ||
      body.idempotencyKey.length > 100 ||
      body.orderItemId.length > 100 ||
      id.length > 100 ||
      (body.title != null && typeof body.title !== 'string') ||
      (body.body !== undefined && typeof body.body !== 'string')
      || !Array.isArray(body.customAnswers)
      || !Number.isSafeInteger(Number(body.formVersion))
      || Number(body.formVersion) < 1
    )
      return Response.json(
        { error: 'Verified order item and idempotency key are required.' },
        { status: 400 },
      );
    // Multipart radio buttons send a single digit. JSON may also send a number.
    const rating = typeof body.rating === 'string' && /^[1-5]$/.test(body.rating) ? Number(body.rating) : body.rating;
    if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5)
      return Response.json({ error: 'Choose a rating from 1 to 5.' }, { status: 400 });
    const reviewTags = parseReviewTags(body.reviewTags);
    if (!reviewTags || (body.tagConfirmation !== undefined && (typeof body.tagConfirmation !== 'string' || !body.tagConfirmation || body.tagConfirmation.length > 1024))) return Response.json({ error: invalidTags }, { status: 400 });
    const photoError = await validateReviewPhotos(files);
    if (photoError)
      return Response.json({ error: photoError }, { status: 400 });
    const requestDigest = await digestReviewRequest({ reviewTags, tagConfirmation: body.tagConfirmation, rewardOffer: body.rewardOffer, orderItemId: body.orderItemId, rating, title: body.title ?? '', body: body.body ?? '' }, files);
    const replay = await productReviewRequestStatus(database, { userId: customer.userId, productId: id,
      orderItemId: body.orderItemId, requestId: body.idempotencyKey, formVersion: Number(body.formVersion),
      customAnswers: body.customAnswers, requestDigest, reviewTags });
    if (replay.status === 'same') return Response.json({ id: replay.id }, { status: 201 });
    if (replay.status === 'conflict') throw new CustomerDataConflictError('This request ID was already used for different review values.');
    if (!(await readControl(database,'reviews')).enabled)
      return Response.json({error:'New reviews are paused. Your previous reviews are saved.'},{status:409});
    if (reviewTags.length && !(await readControl(database, 'reviewTags')).enabled)
      return Response.json({ error: tagsPaused }, { status: 409 });
    const form = await validateReviewFormSubmission(database, Number(body.formVersion), body.customAnswers);
    const eligible = await database
      .prepare(
        `SELECT i.id FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.id=? AND i.product_id=? AND o.customer_id=? AND ${deliveredReviewSql('o','i')}`,
      )
      .bind(body.orderItemId, id, customer.userId)
      .first();
    if (!eligible)
      return Response.json(
        { error: 'Only your delivered purchases can be reviewed.' },
        { status: 409 },
      );
    const photos: ReviewPhotoInput[] = [];
    for (const [index, original] of files.entries()) {
      const file = await sanitizeReviewPhoto(original);
      const photoId = crypto.randomUUID();
      const objectKey = `private/review-photos/${customer.userId}/${photoId}`;
      await requireMediaBucket(bindings).put(objectKey, file.stream(), {
        httpMetadata: { contentType: file.type },
      });
      uploaded.push(objectKey);
      photos.push({
        id: photoId,
        objectKey,
        mimeType: file.type,
        sizeBytes: file.size,
        sortOrder: index,
      });
    }
    const reviewId = await createProductReview(database, {
      userId: customer.userId,
      productId: id,
      orderItemId: body.orderItemId,
      rating,
      title: body.title ?? '',
      body: body.body ?? '',
      requestId: body.idempotencyKey,
      now: Date.now(),
      photos,
      reviewTags,
      tagConfirmation: body.tagConfirmation,
      rewardOffer: body.rewardOffer,
      form,
      requestDigest,
    });
    await cleanUnattached();
    return Response.json({ id: reviewId }, { status: 201 });
  } catch (error) {
    await cleanUnattached();
    if (error instanceof ReviewRewardError) return Response.json({error:error.message},{status:409});
    if (error instanceof BodyTooLargeError) return Response.json({error:error.message},{status:413});
    if (error instanceof InvalidReviewPhotoError || error instanceof SyntaxError) return Response.json({error:error instanceof InvalidReviewPhotoError?error.message:'Invalid review request.'},{status:400});
    if ((error instanceof CustomerAuthorizationError || error instanceof CustomerScopeError))
      return Response.json({ error: error.message,code:error instanceof CustomerAuthorizationError?'access_denied_before_write':'outcome_unconfirmed' }, { status: error.status });
    if (error instanceof CustomerDataConflictError)
      return Response.json({ error: error.message }, { status: 409 });
    if (error instanceof FormRuntimeError) return Response.json({ error: error.code === 'stale_version' ? error.message : 'Form configuration is unavailable.', code: error.code }, { status: error.code === 'stale_version' ? 409 : 503 });
    if (error instanceof FormValidationError) return Response.json({ error: error.message, ...(error.fieldId ? { fieldId: error.fieldId } : {}) }, { status: 400 });
    return Response.json(
      { error: 'The review could not be submitted.' },
      { status: 500 },
    );
  }
}
