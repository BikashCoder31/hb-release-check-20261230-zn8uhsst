import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { ComparisonTable } from '@/components/catalog/comparison-table';
import { publicComparison } from '@/lib/catalog/public-comparison';
import { requireDatabase } from '@/lib/db/d1';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Compare products', robots: { index: false, follow: true } };

export default async function ComparePage({ searchParams }: { searchParams: Promise<{ item?: string | string[] }> }) {
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const result = await publicComparison(db, (await searchParams).item);
  return <div className="min-h-screen bg-[#fffdf9] text-[#14213d]">
    <SiteHeader/>
    <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl space-y-5 px-3 pb-20 pt-6 sm:px-8">
      <Link className="inline-flex min-h-11 items-center font-semibold underline" href="/shop">Back to the shop</Link>
      <h1 className="font-heading text-4xl font-semibold">Compare products</h1>
      {result.status === 'disabled' ? <p>Comparisons are paused. You can still open products in the shop.</p> :
        result.status === 'invalid' ? <p>This link needs a check. Choose up to three different products in the shop.</p> :
          <>
            <p>Choose up to three products. Open each item to check the latest options and delivery details.</p>
            <ComparisonTable helper={result.helper} products={result.products} missing={result.missing}/>
          </>}
    </main>
    <SiteFooter/>
  </div>;
}
