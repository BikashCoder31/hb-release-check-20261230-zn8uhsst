import { HelpChoose } from './help-choose';
import { storefrontPhoto } from '@/components/catalog/storefront-image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { ComparisonProduct } from '@/lib/catalog/public-comparison';
import { StorefrontPrice } from './storefront-price';
import { ComparisonActions, RemoveComparison } from './compare-picker';

const link = 'inline-flex min-h-11 items-center font-semibold text-[#A8232E] underline underline-offset-4';
const productPath = (product: ComparisonProduct) => '/products/' + encodeURIComponent(product.slug);

function Options({ product }: { product: ComparisonProduct }) {
  if (!product.options.length) return [product.size, product.colour].filter(Boolean).join(' · ') || 'One option';
  return <details>
    <summary className="min-h-11 cursor-pointer text-sm font-semibold underline">
      {product.options.length} {product.options.length === 1 ? 'option' : 'options'}
    </summary>
    <ul className="divide-y">
      {product.options.map((option, index) => <li key={option.id} className="py-2">
        <Link prefetch={false} className={link} href={productPath(product) + '?' + new URLSearchParams({ offer: option.id })}>
          {option.name || 'Option ' + (index + 1)}
        </Link>
        <StorefrontPrice pricePaisa={option.price} originalPaisa={option.original} />
        {!option.available && <p className="mt-1 text-sm">Unavailable</p>}
      </li>)}
    </ul>
  </details>;
}

const rows: [string, (product: ComparisonProduct) => ReactNode][] = [
  ['Price', p => p.price === null ? 'Price unavailable' :
    <StorefrontPrice pricePaisa={p.price} originalPaisa={p.original} from={p.from}/>],
  ['When it can ship', p => p.availability],
  ['Options and prices', p => <Options product={p}/>],
  ['Shop', p => <>
    <Link href={'/makers/' + encodeURIComponent(p.sellerId)} className={link}>{p.shop}</Link>
    {p.managed && <p>{p.issuer ? 'Sold and invoiced by ' + p.issuer : 'Seller details need a check'}</p>}
  </>],
  ['Materials', p => p.materials || 'Not listed'],
  ['Country of origin', p => p.origin || 'Not yet confirmed'],
  ['Returns', p => <>
    <p>{p.returns.eligibility}</p>
    <details className="mt-2"><summary className="min-h-11 cursor-pointer font-semibold underline">Conditions</summary>
      <p>{p.returns.conditions}</p>
      <p className="mt-2">{p.returns.protection}</p>
    </details>
  </>],
];

export function ComparisonTable({ products, missing, helper=false }: { helper?:boolean; products: ComparisonProduct[]; missing: boolean }) {
  const slugs = products.map(product => product.slug);
  return <>
    {missing && <output className="block rounded-xl border bg-white p-4">Some products are no longer listed. Choose another item from the shop.</output>}
    <ComparisonActions key={JSON.stringify(slugs)} slugs={slugs} />
    {helper && products.length>1 && <HelpChoose key={JSON.stringify(slugs)} products={products}/>}
    {products.length > 0 && <table className="w-full table-fixed border-collapse wrap-anywhere text-left text-sm leading-6 sm:text-base">
      <caption className="sr-only">Current public prices and product details</caption>
      <thead><tr>{products.map(p => <th key={p.slug} scope="col" className="align-top px-1.5 sm:px-4">
        <Link href={productPath(p)} className="block font-semibold hover:underline">
          {p.image && (
            // eslint-disable-next-line @next/next/no-img-element -- Responsive sources must pass through the original media access checks.
            <img data-media-mode="cover" alt="" loading="lazy" width={320} height={320} sizes="(min-width: 768px) 208px, 33vw" {...storefrontPhoto('/api/product-media/' + encodeURIComponent(p.image), 'card')}
            className="mb-2 aspect-square w-full max-w-52 rounded-xl object-cover"/>)}
          {p.name}
        </Link>
        <RemoveComparison slugs={slugs} slug={p.slug} name={p.name}/>
      </th>)}</tr></thead>
      {rows.map(([name, value]) => <tbody key={name}>
        <tr><th scope="rowgroup" colSpan={products.length} className="border-y border-[#e2d6c2] bg-[#F3EEE3] p-2 font-semibold sm:px-4">{name}</th></tr>
        <tr>{products.map(p => <td key={p.slug} className="border-r border-[#e2d6c2] px-1.5 py-3 align-top last:border-r-0 sm:px-4">
          {value(p)}
        </td>)}</tr>
      </tbody>)}
    </table>}
  </>;
}
