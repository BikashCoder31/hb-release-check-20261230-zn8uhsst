import { hasStaffPermissionBySubject } from '@/lib/db/repositories/staff-permissions';
import { env } from 'cloudflare:workers';
import { getAuthenticatedUser } from '@/app/auth';
import { requireDatabase, requireMediaBucket } from '@/lib/db/d1';
import { getReviewPhotoAccess } from '@/lib/db/repositories/review-extras';
export const dynamic = 'force-dynamic';
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const headers = {
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  };
  const missing = () =>
    Response.json({ error: 'Photo not found.' }, { status: 404, headers });
  const bindings = env as unknown as { DB?: D1Database; MEDIA?: R2Bucket };
  const db = requireDatabase(bindings);
  const { id } = await params;
  const photo = await getReviewPhotoAccess(db, id);
  if (!photo) return missing();
  const allowedPrivateRead = async () => {
    const identity = await getAuthenticatedUser();
    if (!identity) return false;
    const allowed = await db
      .prepare(
        `SELECT u.id FROM users u JOIN user_roles r ON r.user_id=u.id
         WHERE HEX(u.auth_subject)=HEX(?) AND u.status='active' AND r.role='customer' AND HEX(u.id)=HEX(?) LIMIT 1`,
      )
      .bind(identity.userId, photo.customerId)
      .first();
    return Boolean(allowed) || await hasStaffPermissionBySubject(db, identity.userId, 'product.review');
  };
  if (!photo.isPublic && !await allowedPrivateRead()) return missing();
  const object = await requireMediaBucket(bindings).get(photo.objectKey);
  if (!object) return missing();
  // A moderator can hide a photo while the object is being fetched.
  const latest = await getReviewPhotoAccess(db, id);
  if (!latest || latest.objectKey !== photo.objectKey || latest.mimeType !== photo.mimeType ||
      latest.customerId !== photo.customerId || (!latest.isPublic && !await allowedPrivateRead()) ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(photo.mimeType)) {
    await object.body.cancel().catch(() => undefined);
    return missing();
  }
  return new Response(object.body, {
    headers: {
      ...headers,
      'content-type': photo.mimeType,
      'content-disposition': 'inline; filename="customer-photo"',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
