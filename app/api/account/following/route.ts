import { signInPath } from '@/app/auth';
import { env } from 'cloudflare:workers';
import { CustomerAuthorizationError, getCustomerReadContext } from '@/lib/auth/customer';
import { requireCustomerIntentApi } from '@/lib/auth/customer-intent';
import { CustomerScopeError } from '@/lib/auth/customer-scope';
import { showControl } from '@/lib/control-centre/access';
import { getPublicMakerProfile } from '@/lib/db/repositories/customers';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { changeShopFollow, FollowError, shopFollowState, validShopId } from '@/lib/sellers/shop-following';

export const dynamic='force-dynamic';
function json(data:unknown,status=200){
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie'}});
}
function failure(error:unknown){
  if(error instanceof CustomerAuthorizationError||error instanceof CustomerScopeError||error instanceof FollowError)
    return json({error:error.message},error.status);
  if(error instanceof BodyTooLargeError)return json({error:error.message},413);
  if(error instanceof SyntaxError)return json({error:'Check the shop and try again.'},400);
  return json({error:'We could not confirm your saved shops. Retry the same change.'},503);
}
export async function GET(request:Request){
  try{
    const search=new URL(request.url).searchParams;
    const shopId=search.get('shop');
    if(search.size!==1||!validShopId(shopId))return json({error:'Choose a shop.'},400);
    const db=requireDatabase(env as {DB?:D1Database});
    if((await getPublicMakerProfile(db,shopId))?.id!==shopId)return json({error:'Open your saved shops to check this shop.'},404);
    const [{customer,authenticated},enabled]=await Promise.all([getCustomerReadContext(),showControl(db,'shopFollowing',shopId)]);
    if(!customer)return json({enabled,authenticated,...(authenticated?{}:{signIn:signInPath('/makers/'+encodeURIComponent(shopId))})});
    return json({enabled,authenticated,actor:customer.userId,...await shopFollowState(db,customer.userId,shopId)});
  }catch(error){return failure(error);}
}
export async function POST(request:Request){
  if(!isTrustedMutationRequest(request)||!request.headers.get(ACTOR_INTENT_HEADER))
    return json({error:'Open your account again to change saved shops.'},403);
  try{
    const customer=await requireCustomerIntentApi(request);
    const body=await readBoundedJsonObject(request);
    return json(await changeShopFollow(requireDatabase(env as {DB?:D1Database}),customer.userId,body));
  }catch(error){return failure(error);}
}
