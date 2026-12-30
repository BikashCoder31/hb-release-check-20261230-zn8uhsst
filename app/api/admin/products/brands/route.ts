import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { brandPanel, BrandConflict, reviewBrand } from '@/lib/products/brand-directory';

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

export async function POST(request:Request){
  if(!isTrustedMutationRequest(request))return reply({error:'Open the brand list to make changes.'},403);
  const intendedActorId=request.headers.get('x-hastabazaar-actor');
  if(!intendedActorId)return reply({error:'Reopen the brand list.'},400);
  try{
    const actor=await requireStaffApi('business_settings.manage',{intendedActorId});
    if(actor.role!=='super_admin')return reply({error:'Ask a Super Admin to review this brand.'},403);
    const db=requireDatabase(env as {DB?:D1Database});
    await reviewBrand(db,actor.id,await readBoundedJsonObject(request));
    return reply(await brandPanel(db));
  }catch(error){
    if(error instanceof StaffAuthorizationError)return reply({error:error.message},error.status);
    if(error instanceof BodyTooLargeError)return reply({error:error.message},413);
    if(error instanceof RangeError)return reply({error:error.message},400);
    if(error instanceof BrandConflict)return reply({error:error.message},409);
    return reply({error:'Check the brand history or retry this same change.'},503);
  }
}
