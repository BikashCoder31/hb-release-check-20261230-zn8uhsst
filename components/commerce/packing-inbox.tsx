import Link from 'next/link';
import { adjustmentInbox } from '@/lib/orders/order-adjustment';
import { packingInbox, type PackingActor } from '@/lib/orders/packing-change';
import { customerDateTime } from '@/lib/orders/customer-parcel-state';

export async function PackingInbox({
  db,
  actor,
}: {
  db: D1Database;
  actor: PackingActor;
}) {
  const [packing, adjustments] = await Promise.all([
    packingInbox(db, actor),
    adjustmentInbox(db, actor),
  ]);
  return (
    <>
      <Requests rows={adjustments} actor={actor} adjustments />
      <Requests rows={packing} actor={actor} />
    </>
  );
}

function Requests({
  rows,
  actor,
  adjustments = false,
}: {
  rows: Awaited<ReturnType<typeof packingInbox>>;
  actor: PackingActor;
  adjustments?: boolean;
}) {
  const title = adjustments ? 'Order changes' : 'Packing requests';
  if (!rows.length) return null;
  return (
    <section
      aria-label={title}
      className="mb-4 min-w-0 space-y-2 rounded-xl border border-[#D4C2A6] bg-[#FCF9F4] p-4 text-[#14213D]"
    >
      <h2 className="font-semibold">{title}</h2>
      <ul className="divide-y">
        {rows.map((row) => {
          const id = encodeURIComponent(row.orderId);
          const anchor = encodeURIComponent(row.sellerId);
          const href =
            actor.role === 'customer'
              ? '/orders/' +
                encodeURIComponent(row.orderNumber) +
                '#parcel-' +
                anchor
              : actor.role === 'seller'
                ? '/seller/orders/' + id + '#order-details'
                : '/admin/orders/' + id + '#packing-requests';
          const waiting = row.action === 'ask' ? 'seller' : 'customer';
          const label =
            actor.role === waiting
              ? 'Your turn'
              : waiting === 'seller'
                ? 'Waiting for the shop'
                : 'Waiting for the customer';
          return (
            <li key={row.orderId + ':' + row.sellerId}>
              <Link
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-2 text-sm [overflow-wrap:anywhere]"
                href={
                  adjustments
                    ? href.split('#')[0] +
                      '#order-change' +
                      (actor.role === 'seller' ? '' : '-' + anchor)
                    : href
                }
              >
                <span className="font-semibold underline underline-offset-4">
                  {row.orderNumber}
                  {actor.role === 'seller' ? '' : ' · ' + row.sellerName}
                </span>
                <span>
                  {label} · {customerDateTime(row.startedAt)} Nepal time
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
