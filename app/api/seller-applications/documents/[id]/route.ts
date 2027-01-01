import { getCurrentSellerProof } from '@/lib/sellers/proof-current';
import { env } from 'cloudflare:workers';
import { requireSellerCenterApi, SellerCenterAuthorizationError } from '@/lib/auth/seller-center';
import { requireDatabase, requireMediaBucket } from '@/lib/db/d1';
import { evidenceFileDisposition } from '@/lib/http/content-disposition';

export async function GET(_request:Request,context:{params:Promise<{id:string}>}) {
  const reply=(error:string,status:number)=>Response.json({error},{status,headers:{'Cache-Control':'no-store'}});
  try {
    const viewer=await requireSellerCenterApi(),bindings=env as unknown as {DB?:D1Database;MEDIA?:R2Bucket};
    const {id}=await context.params,database=requireDatabase(bindings);
    const owned=()=>database.prepare(`SELECT d.object_key AS objectKey,d.original_name AS originalName,d.mime_type AS mimeType
      FROM seller_documents d JOIN seller_profiles s ON s.id=d.seller_id JOIN users u ON u.id=s.user_id
      WHERE d.id=? AND d.status<>'withdrawn' AND HEX(d.id)=HEX(?) AND s.user_id=? AND HEX(s.user_id)=HEX(?) AND u.status='active' AND EXISTS(SELECT 1 FROM user_roles WHERE user_id=u.id AND role IN ('customer','seller'))`)
      .bind(id,id,viewer.userId,viewer.userId).first<{objectKey:string;originalName:string;mimeType:string}>();
    const document=await owned();
    if(!document) return reply('Document not found.',404);
    const object=await getCurrentSellerProof(database, id, bindings,requireMediaBucket(bindings),document.objectKey,document.mimeType); if(!object) return reply('Document file is unavailable.',404);
    // Recheck the signed-in owner and the exact record after storage I/O.
    const current=await requireSellerCenterApi(),latest=await owned();
    if(current.userId!==viewer.userId||!latest||latest.objectKey!==document.objectKey||
      latest.mimeType!==document.mimeType||latest.originalName!==document.originalName)
      return reply('Reopen the document from your current account.',403);
    const mime=['application/pdf','image/jpeg','image/png'].includes(document.mimeType)?document.mimeType:'application/octet-stream';
    return new Response(object.body,{headers:{'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie','Content-Type':mime,
      'Content-Disposition':evidenceFileDisposition(document.originalName,mime),'X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'; frame-ancestors 'none'"}});
  } catch(error) { return reply(error instanceof SellerCenterAuthorizationError?error.message:'Document could not be opened.',error instanceof SellerCenterAuthorizationError?error.status:503); }
}
