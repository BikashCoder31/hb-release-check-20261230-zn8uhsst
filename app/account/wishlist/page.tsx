import Link from 'next/link';
import { env } from 'cloudflare:workers';
import { Heart } from 'lucide-react';
import { AccountEmpty, AccountHeading } from '@/components/account/account-ui';
import { SavedProductGrid } from '@/components/account/saved-product-grid';
import { requireCustomerPage } from '@/lib/auth/customer';
import { requireDatabase } from '@/lib/db/d1';
import { savedCollections } from '@/lib/account/collections';
import { listWishlist } from '@/lib/db/repositories/customers';

export default async function WishlistPage() {
  const customer = await requireCustomerPage('/account/wishlist');
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const items = await listWishlist(db, customer.userId);
  const collections = items.length ? await savedCollections(db,customer.userId,items) : null;
  return (
    <div>
      <AccountHeading
        eyebrow="Your account"
        title="Saved items"
        description="Find the items you saved. Prices and availability may change."
      />
      <Link href="/account/following" className="mb-3 inline-flex min-h-11 items-center font-semibold underline">Saved shops and new items</Link>
      {collections ? (
        <>
          <p className="mb-4 text-sm text-muted-foreground">
            {items.length} saved {items.length === 1 ? 'piece' : 'pieces'}
          </p>
          {collections.enabled ? <p className="mb-4 text-sm">Group pieces in private collections. Only you can see the names.</p> :
            collections.labels.length > 0 && <p className="mb-4 text-sm">Adding to collections is paused. You can still see your lists and remove items.</p>}
          {[...collections.groups].map(([label,group]) => <section key={label} className="mb-7">
            {!!collections.labels.length && <h2 className="mb-3 wrap-anywhere font-heading text-2xl">{label || 'Other saved items'} · {group.length}</h2>}
            <SavedProductGrid items={group} collection={{...collections,label,actor:customer.userId}} />
          </section>)}
        </>
      ) : (
        <AccountEmpty
          icon={Heart}
          title="A place for your favourites."
          description="Tap the heart on a product to save it here for another day."
          href="/shop"
          action="Find something you love"
        />
      )}
    </div>
  );
}

export const metadata = { title: 'Wishlist' };
