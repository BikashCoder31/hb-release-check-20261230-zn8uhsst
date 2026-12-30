import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { evidenceFileDisposition } from '@/lib/http/content-disposition';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { reviewConversionFile } from '@/lib/managed-commerce/conversion';
import { ManagedMakerAuthorizationError } from '@/lib/managed-commerce/maker-authority';
import {
  conversionRuntime,
  conversionStorage,
  upgradeEnvironment,
} from '@/lib/managed-commerce/upgrade-environment';
export const dynamic = 'force-dynamic';
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const headers = {
    'Cache-Control': 'private, no-store, max-age=0',
    Vary: 'Cookie',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  const failed = (status: number) =>
    Response.json(
      { error: 'Reopen the current business files from this shop.' },
      { headers, status },
    );
  try {
    const environment = upgradeEnvironment();
    const intendedActorId = request.headers.get('x-hastabazaar-actor');
    const sellerId = (await params).id;
    if (
      !conversionRuntime(environment) ||
      !isTrustedMutationRequest(request) ||
      !intendedActorId ||
      request.headers.get('x-hastabazaar-shop') !== sellerId
    )
      return failed(403);
    const staff = () =>
      requireStaffApi('seller.application.review', { intendedActorId });
    const actor = await staff();
    if (actor.role !== 'super_admin' || actor.id !== intendedActorId)
      return failed(403);
    const query = new URL(request.url).searchParams;
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    const { bytes, document } = await reviewConversionFile(
      db,
      {
        storage: conversionStorage(),
        environment,
        role: actor.role,
        actorId: actor.id,
        sellerId,
        now: Date.now(),
      },
      query.get('file'),
      query.get('revision'),
      async () => {
        const current = await staff();
        if (
          current.id !== actor.id ||
          current.role !== actor.role ||
          current.authSubject !== actor.authSubject
        )
          throw new ManagedMakerAuthorizationError();
      },
    );
    return new Response(bytes, {
      headers: {
        ...headers,
        'Content-Type': document.mimeType,
        'Content-Disposition': evidenceFileDisposition(
          document.originalName,
          document.mimeType,
        ).replace(/^inline;/, 'attachment;'),
      },
    });
  } catch (error) {
    return failed(
      error instanceof StaffAuthorizationError ||
        error instanceof ManagedMakerAuthorizationError
        ? error.status
        : 409,
    );
  }
}
