import { mayHaveDeliveredItems } from '@/lib/reviews/eligibility';
import { showControl } from '@/lib/control-centre/access';
import { env } from 'cloudflare:workers';
import { Package, ShieldCheck } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { accountAction, accountSurface, touchTargets } from '@/components/account/account-sections';
import { reviewClaimState, reviewOffer } from '@/lib/incentives/review-rewards';
import { ReviewPoints } from '@/components/account/review-points';
import { ReviewForm } from '@/components/account/review-form';
import { BuyerReviewEdit, PrivateScores } from '@/components/commerce/review-tools';
import { ownReviewTools, reviewFormOptions } from '@/lib/reviews/tools';
import { requireCustomerPage } from '@/lib/auth/customer';
import { requireDatabase } from '@/lib/db/d1';
import { readCustomerOrderParcels } from '@/lib/orders/customer-parcels';
import { customerDate } from '@/lib/orders/customer-parcel-state';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Rate items', robots: { index: false, follow: false } };

export default async function RateOrderItems({ params }: { params: Promise<{ orderNumber: string }> }) {
  const { orderNumber } = await params;
  if (!orderNumber || orderNumber.length > 100) notFound();
  const customer = await requireCustomerPage('/account/reviews/' + encodeURIComponent(orderNumber));
  const database = requireDatabase(env as unknown as { DB?: D1Database });
  const order = await database.prepare(`SELECT id,status,delivered_at AS deliveredAt FROM orders
    WHERE order_number=? AND HEX(customer_id)=HEX(?)`).bind(orderNumber, customer.userId).first<{id:string; status:string; deliveredAt:number|null}>();
  if (!order || !mayHaveDeliveredItems(order.status)) notFound();
  const [tools, open, edits, service] = await Promise.all([
    ownReviewTools(database, order.id, customer.userId), showControl(database, 'reviews'),
    showControl(database, 'reviewEdits'), showControl(database, 'reviewService'),
  ]);
  if (!open && ![...tools.values()].some(tool => tool.review || tool.quality)) return <section className={accountSurface + ' space-y-3 p-5'}>
    <h1 className="text-xl font-semibold">New reviews are paused</h1>
    <p>Your earlier reviews are saved. For help with an item, open your order.</p>
    <Link className={accountAction} href="/account/orders">My orders</Link>
  </section>;
  const options = await reviewFormOptions(database);
  const packages = (await readCustomerOrderParcels(database, [order.id], { withCash: false })).get(order.id) ?? [];
  const items = packages.flatMap(parcel => parcel.items.map(item => ({ ...item, seller: parcel.sellerName, tool: tools.get(item.id) })))
    .flatMap(item => item.productId && (item.reviewable || item.tool?.review || item.tool?.quality || service && item.tool)
      ? [{ ...item, productId: item.productId }] : []);
  const choices = await Promise.all(items.map(async item => ({
    offer: open && item.reviewable ? await reviewOffer(database,customer.userId,item.id) : null,
    claim: item.tool?.review ? await reviewClaimState(database,customer.userId,item.tool.review.id) : null,
  })));
  const help = '/orders/' + encodeURIComponent(orderNumber) + '#order-help';
  return (
    <div className={touchTargets + " mx-auto min-w-0 max-w-[800px] space-y-4 text-[#14213d]"}>
      <p className="flex flex-wrap items-center gap-2 text-sm text-[#675c4b]">
        <Link href="/account/orders" className="inline-flex min-h-11 items-center hover:underline">My orders</Link><span aria-hidden="true">/</span> Rate {orderNumber}
      </p>
      <h1 className="font-heading text-4xl leading-tight tracking-tight sm:text-5xl">{options.reviewWords.heading.en}<span lang="ne" className="mt-1 block text-xl">{options.reviewWords.heading.ne}</span></h1>
      <p className="text-sm text-[#465573]">Honest reviews help other shoppers and tell makers what to keep doing.</p>
      {!open && <p className="text-sm">New reviews are paused. Your earlier reviews are saved.</p>}
      {items.length ? items.map((item,index) => (
        <article key={item.id} className={accountSurface + ' grid min-w-0 gap-4 p-4 sm:grid-cols-[7rem_minmax(0,1fr)] sm:p-5'}>
          {item.mediaId ? <Image src={`/api/product-media/${encodeURIComponent(item.mediaId)}`} alt="" width={112} height={112} data-media-mode="contain" unoptimized className="size-28 rounded-xl border border-[#e3d8c7] bg-white object-contain" /> :
            <span className="grid size-28 place-items-center rounded-xl border bg-white"><Package className="size-6" aria-hidden="true" /></span>}
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{item.name}</h2>
            <p className="text-sm text-[#465573]">{item.seller}{order.deliveredAt ? ' · delivered ' + customerDate(order.deliveredAt) : ''}</p>
            {open && item.reviewable && <ReviewForm rewardOffer={choices[index].offer} {...options} orderItemId={item.id} orderNumber={orderNumber} productId={item.productId} actorId={customer.userId} />}
            {item.tool?.review && choices[index].claim && <ReviewPoints key={item.tool.review.id} actor={customer.userId}
              reviewId={item.tool.review.id} claim={choices[index].claim!} />}
            {item.tool?.review && <BuyerReviewEdit key={item.tool.review.id + item.tool.review.previous}
              review={item.tool.review} enabled={edits} actorId={customer.userId}/>}
            {item.tool && (service || item.tool.quality) && <PrivateScores itemId={item.id} actorId={customer.userId} saved={item.tool.quality}/>}
          </div>
        </article>
      )) : <section className={accountSurface + ' space-y-2 p-4'}>
        <h2 className="font-semibold">No items are waiting for a review</h2>
        <p className="text-sm text-[#465573]">You can check submitted reviews in My orders.</p>
        <Link href="/account/orders" className={accountAction}>Open My orders</Link>
      </section>}
      <div className="flex items-start gap-2 rounded-xl bg-[#ebe1d1] p-3 text-sm">
        <ShieldCheck className="mt-1 size-4 shrink-0" aria-hidden="true" />
        <p>Problem with an item? <Link href={help} className="inline-flex min-h-11 items-center font-semibold text-[#a8232e] underline">Get help</Link> to reach our support team.</p>
      </div>
    </div>
  );
}
