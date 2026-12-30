import { env } from 'cloudflare:workers';
import { CustomerAuthorizationError } from '@/lib/auth/customer';
import { requireCustomerIntentApi } from '@/lib/auth/customer-intent';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { consumeAuthenticatedPublicRateLimit, rateLimitJson } from '@/lib/http/rate-limit';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { claimReviewPoints, ReviewRewardError } from '@/lib/incentives/review-rewards';

export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
export async function POST(request:Request) {
  if (!isTrustedMutationRequest(request) || !request.headers.get(ACTOR_INTENT_HEADER))
    return reply({error:'Open the rating page in your own account.'},403);
  try {
    const customer=await requireCustomerIntentApi(request);
    const db=requireDatabase(env as unknown as {DB?:D1Database});
    const rate=await consumeAuthenticatedPublicRateLimit(db,request,{scope:'review-reward:'+customer.userId,limit:30,windowMs:3_600_000});
    if (!rate.allowed) return rateLimitJson(rate);
    const body=await readBoundedJsonObject(request);
    const {reviewId,requestId}=body;
    if (Object.keys(body).some(key=>!['reviewId','requestId'].includes(key)) ||
      typeof reviewId!=='string' || !/^[\w-]{1,100}$/.test(reviewId) ||
      typeof requestId!=='string' || !/^[\w-]{8,100}$/.test(requestId)) return reply({error:'Check this review and try again.'},400);
    return reply(await claimReviewPoints(db,{userId:customer.userId,authSubject:customer.authSubject,reviewId,requestId,now:Date.now()}));
  } catch (error) {
    if (error instanceof CustomerAuthorizationError) return reply({error:error.message},error.status);
    if (error instanceof ReviewRewardError) return reply({error:error.message},409);
    if (error instanceof BodyTooLargeError) return reply({error:error.message},413);
    if (error instanceof SyntaxError) return reply({error:'Check your request.'},400);
    return reply({error:'We couldn’t confirm your points. Check Rewards before trying again.'},503);
  }
}
