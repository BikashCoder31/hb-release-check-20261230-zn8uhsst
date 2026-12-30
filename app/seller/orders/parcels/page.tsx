import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { requireSellerCenterPage } from '@/lib/auth/seller-center';
import { requireDatabase } from '@/lib/db/d1';
import { parcelToolsAccess } from '@/lib/orders/parcel-tools';
import { ParcelTools } from '@/components/seller/parcel-tools';
import { readSellerOrderQueue } from '../order-queue';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Packing and pickup · Seller Studio' };

export default async function SellerParcelsPage() {
  const seller = await requireSellerCenterPage('/seller/orders/parcels');
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const tools =
    seller.sellerId && seller.approvedSeller
      ? await parcelToolsAccess(db, seller.sellerId).catch(() => null)
      : null;
  const open = tools && (tools.codes || tools.max > 1 || tools.prepareMax>1);
  const orders =
    open && seller.sellerId
      ? await readSellerOrderQueue(db, seller.sellerId)
      : [];
  const choices = orders.flatMap(({ id, orderNumber, items }) => {
    const current = items.filter((item) =>
      ['confirmed', 'packing', 'ready_for_pickup'].includes(item.status),
    );
    return current.length
      ? [{ id, orderNumber, name: current[0].name, count: current.length }]
      : [];
  });
  return (
    <div className="mx-auto max-w-4xl space-y-5 text-[#14213D]">
      <Link
        href="/seller/orders"
        className="inline-flex min-h-11 items-center font-semibold underline"
      >
        Back to orders
      </Link>
      <h1 className="font-heading text-3xl md:text-4xl">Packing and pickup</h1>
      {open ? (
        <ParcelTools
          key={seller.userId + ':' + seller.sellerId}
          actorId={seller.userId}
          orders={choices}
          {...tools}
        />
      ) : (
        <p>
          Parcel tools are unavailable for this shop. Open Orders to check each
          parcel by hand.
        </p>
      )}
    </div>
  );
}
