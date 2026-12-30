import { env } from 'cloudflare:workers';
import { getCustomerUser } from '@/lib/auth/customer';
import {
  RECEIPT_COOKIE,
  hashOpaqueToken,
  readCookie,
} from '@/lib/cart/session';
import { requireDatabase } from '@/lib/db/d1';
import { getLiveManagedInvoiceDocument } from '@/lib/db/repositories/live-managed-documents';
import { invoicePrintOptions } from '@/lib/documents/invoice-print';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ orderNumber: string; id: string }> },
) {
  const { orderNumber, id } = await context.params;
  const token = readCookie(request, RECEIPT_COOKIE);
  const customer = await getCustomerUser();
  const db = requireDatabase(env as { DB?: D1Database });
  const document =
    token || customer
      ? await getLiveManagedInvoiceDocument(db, {
          orderNumber,
          invoiceId: id,
          receiptTokenHash: token ? await hashOpaqueToken(token) : null,
          customerId: customer?.userId ?? null,
        })
      : null;
  return Response.json(
    document ? await invoicePrintOptions(db, document) : null,
    {
      status: document ? 200 : 404,
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
    },
  );
}
