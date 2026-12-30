import { env } from 'cloudflare:workers';
import {
  requireExistingCustomerApi,
  CustomerAuthorizationError,
} from '@/lib/auth/customer';
import {
  requireSellerCenterApi,
  SellerCenterAuthorizationError,
} from '@/lib/auth/seller-center';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import {
  QuestionError,
  QuestionDenied,
  inbox,
  type QuestionActor,
} from '@/lib/products/question-source';
import { saveQuestion } from '@/lib/products/question-actions';

export const dynamic = 'force-dynamic';
const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
async function actor(role: unknown, id: string): Promise<QuestionActor> {
  if (role === 'customer') {
    const owner = await requireExistingCustomerApi();
    if (owner.userId === id) return { role, id };
  } else if (role === 'seller') {
    const seller = await requireSellerCenterApi();
    if (seller.userId === id && seller.sellerId)
      return { role, id, sellerId: seller.sellerId };
  } else if (role === 'staff') {
    const reviewer = await requireStaffApi('product.review', {
      intendedActorId: id,
    });
    if (reviewer.id === id) return { role, id };
  }
  throw new QuestionDenied();
}
async function handle(request: Request) {
  try {
    const id = request.headers.get('x-hastabazaar-actor');
    if (!id) throw new QuestionDenied();
    const db = requireDatabase(env as { DB?: D1Database });
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams;
      return reply(
        await inbox(
          db,
          await actor(query.get('role'), id),
          Number(query.get('page') ?? 1),
        ),
      );
    }
    if (!isTrustedMutationRequest(request)) throw new QuestionDenied();
    const body = await readBoundedJsonObject(request);
    await saveQuestion(db, await actor(body.role, id), body);
    return reply({ ok: true });
  } catch (error) {
    if (
      error instanceof CustomerAuthorizationError ||
      error instanceof SellerCenterAuthorizationError ||
      error instanceof StaffAuthorizationError ||
      error instanceof QuestionError
    )
      return reply({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError)
      return reply({ error: error.message }, 413);
    if (error instanceof SyntaxError)
      return reply({ error: 'Check the form and retry.' }, 400);
    return reply(
      { error: 'Questions are unavailable. Refresh to check what was saved.' },
      503,
    );
  }
}
export async function GET(request: Request) {
  return handle(request);
}
export async function POST(request: Request) {
  return handle(request);
}
