import {createHash} from 'node:crypto';
import {getSellerProof,type SellerProofBindings} from '@/lib/sellers/proof-storage';
import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase, requireMediaBucket } from '@/lib/db/d1';
import { hasActorIntentMismatch } from '@/lib/http/actor-intent';
import { evidenceFileDisposition } from '@/lib/http/content-disposition';
import { recordPackingPhotoAccess,getSellerDispatchPhotoForCase, sellerDispatchPhotoReadEnabled } from '@/lib/orders/seller-dispatch-evidence';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status: number) =>
  Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });

export async function GET(request: Request, context: { params: Promise<{ id: string; photoId: string }> }) {
  try {
    const bindings = env as unknown as { DB?: D1Database } & SellerProofBindings;
    const db = requireDatabase(bindings);
    const { id: caseId, photoId } = await context.params;
    const secure=/^pack-[A-Za-z0-9_-]{22}-hbproof1$/.test(photoId);
    if (!secure&&!sellerDispatchPhotoReadEnabled(db)) return json({ error: 'Dispatch photo not found.' }, 404);
    const staff = await requireStaffApi('case.manage');
    if (hasActorIntentMismatch(request, staff.id)) return json({ error: 'Evidence access changed.' }, 403);
    const photo = await getSellerDispatchPhotoForCase(db, caseId, photoId, staff.id);
    if (!photo || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.mimeType)) {
      return json({ error: 'Dispatch photo not found.' }, 404);
    }
    if(secure&&photo.objectKey!=='private/seller-dispatch-evidence/'+photoId)return json({error:'Dispatch photo not found.'},404);
    const bucket=requireMediaBucket(bindings);
    const object = secure?await getSellerProof(bindings,bucket,photo.objectKey,photo.mimeType):await bucket.get(photo.objectKey);
    if (!object) return json({ error: 'Dispatch photo not found.' }, 404);
    const current = await requireStaffApi('case.manage');
    if (current.id !== staff.id || hasActorIntentMismatch(request, current.id)) {
      return json({ error: 'Evidence access changed.' }, 403);
    }
    if(secure){
     if(!(object.body instanceof Uint8Array)||object.body.byteLength!==photo.bytes||createHash('sha256').update(object.body).digest('hex')!==photo.sha256)
       return json({error:'Dispatch evidence could not be checked.'},503);
     await recordPackingPhotoAccess(db,caseId,photoId,current);
    }
    return new Response(object.body, {
      headers: {
        'content-type': photo.mimeType,
        'content-disposition': evidenceFileDisposition('dispatch-photo', photo.mimeType),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
      },
    });
  } catch (error) {
    if (error instanceof StaffAuthorizationError) return json({ error: error.message }, error.status);
    return json({ error: 'Dispatch evidence could not be read.' }, 503);
  }
}
