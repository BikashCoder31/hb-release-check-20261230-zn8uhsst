import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { requireCustomerPage } from '@/lib/auth/customer';
import { AccountHeading } from '@/components/account/account-ui';
import { SavedShop } from '@/components/account/followed-shop';
import { requireDatabase } from '@/lib/db/d1';
import { followedShops } from '@/lib/sellers/shop-following';

export const dynamic='force-dynamic';
export const metadata={title:'Saved shops'};
export default async function FollowingPage({searchParams}:{searchParams:Promise<{page?:string}>}){
  const customer=await requireCustomerPage('/account/following');
  const {page}=await searchParams;
  const current=typeof page==='string'&&/^[1-9]\d{0,5}$/.test(page)?Number(page):1;
  const {rows,hasNext}=await followedShops(requireDatabase(env as {DB?:D1Database}),customer.userId,current);
  return <div className="min-w-0 space-y-4">
    <AccountHeading eyebrow="Your account" title="Saved shops"
      description="Only you can see this list. Check here for the six latest items from each shop. Times are in Nepal time."/>
    {rows.map(shop=><SavedShop key={shop.revision} shop={shop} actor={customer.userId}/>)}
    {!rows.length&&<div className="rounded-xl border p-4">
      <p>{current===1?'Follow a shop from its page to save it here.':'There are no more saved shops on this page.'}</p>
      <Link href="/shop" className="inline-flex min-h-11 items-center font-semibold underline">Explore products</Link>
    </div>}
    {(current>1||hasNext)&&<nav aria-label="Saved shop pages" className="flex flex-wrap gap-4 font-semibold underline">
      {current>1&&<Link href={'/account/following?page='+(current-1)}>Previous shops</Link>}
      {hasNext&&<Link href={'/account/following?page='+(current+1)}>More shops</Link>}
    </nav>}
  </div>;
}
