'use client';

import Link from 'next/link';
import { useState } from 'react';
import { taskTime } from '@/lib/admin/task-time';
import { FollowButton } from '@/components/catalog/shop-actions';
import type { followedShops } from '@/lib/sellers/shop-following';

type FollowedShop=Awaited<ReturnType<typeof followedShops>>['rows'][number];
export function SavedShop({shop,actor}:{shop:FollowedShop;actor:string}){
  const [removed,setRemoved]=useState(false);
  if(removed)return <output className="block rounded-xl border bg-card p-4">Shop removed. Its new items are no longer in your list.</output>;
  return <article className="min-w-0 space-y-3 rounded-2xl border border-[#ded2c3] bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="font-heading text-2xl font-semibold wrap-anywhere">
          {shop.name?<Link className="underline underline-offset-4" href={'/makers/'+encodeURIComponent(shop.shopId)}>{shop.name}</Link>:'Shop currently unavailable'}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">Following since {taskTime(shop.followedAt)}</p>
      </div>
      <FollowButton actor={actor} shopId={shop.shopId} state={{following:true,revision:shop.revision}}
        onChange={next=>setRemoved(!next.following)}/>
    </div>
    {shop.alerts?<div>
      <h3 className="font-semibold">New since you followed</h3>
      {shop.products.length?<ul className="divide-y">
        {shop.products.map(item=><li key={item.slug}>
          <Link className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2" href={'/products/'+encodeURIComponent(item.slug)}>
            <span className="font-medium underline wrap-anywhere">{item.name}</span>
            <span className="text-sm text-muted-foreground">{taskTime(item.since)}</span>
          </Link>
        </li>)}
      </ul>:<p className="text-sm">No new items yet. Check here when you visit again.</p>}
    </div>:shop.name?<p className="text-sm">New item alerts are paused for this shop.</p>:null}
  </article>;
}
