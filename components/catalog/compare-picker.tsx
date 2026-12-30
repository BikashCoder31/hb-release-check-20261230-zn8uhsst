'use client';

import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import { Check, Columns2 } from 'lucide-react';
import { comparisonHref, comparisonItems, comparisonLimit } from '@/lib/catalog/comparison';

const storageKey = 'hb:compare-products';
const changed = 'hb:comparison-changed';
let fallback: string | undefined;
function snapshot() {
  if (fallback !== undefined) return fallback;
  try { return sessionStorage.getItem(storageKey) || '[]'; }
  catch { return '[]'; }
}
function subscribe(callback: () => void) {
  window.addEventListener(changed, callback);
  return () => window.removeEventListener(changed, callback);
}
function useChoices() {
  const raw = useSyncExternalStore(subscribe, snapshot, () => '[]');
  try { return comparisonItems(JSON.parse(raw)) ?? []; }
  catch { return []; }
}
function save(slugs: string[]) {
  const value = JSON.stringify(slugs);
  try { sessionStorage.setItem(storageKey, value); fallback = undefined; }
  catch { fallback = value; }
  window.dispatchEvent(new Event(changed));
}

const action = 'inline-flex min-h-11 items-center justify-center gap-1.5 text-sm font-semibold text-[#A8232E] underline underline-offset-4';
export function ComparePicker({ slug, name }: { slug: string; name: string }) {
  const choices = useChoices();
  if (!comparisonItems(slug)) return null;
  const selected = choices.includes(slug);
  const full = !selected && choices.length >= comparisonLimit;
  return <div className="flex flex-wrap items-center gap-x-3">
    {full ? <Link prefetch={false} href={comparisonHref(choices)} className={action}>Review 3 picks to swap</Link> :
      <button type="button" aria-pressed={selected} aria-label={'Compare ' + name}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[#46536f] aria-pressed:text-[#1f664b]"
        onClick={() => save(selected ? choices.filter(item => item !== slug) : [...choices, slug])}>
        {selected ? <Check aria-hidden="true" className="size-4"/> : <Columns2 aria-hidden="true" className="size-4"/>}
        {selected ? 'Added' : 'Compare'}
      </button>}
    {selected && <Link prefetch={false} href={comparisonHref(choices)} className={action}>View ({choices.length})</Link>}
  </div>;
}

export function ComparisonSummary() {
  const picks = useChoices();
  return <div aria-live="polite" className="empty:hidden">
    {picks.length > 0 && <div className="flex flex-wrap items-center gap-x-5 rounded-xl border border-[#e2d6c2] bg-white px-4 py-1">
      <span className="text-sm">{picks.length} of {comparisonLimit} chosen</span>
      <Link prefetch={false} className={action} href={comparisonHref(picks)}>Compare products</Link>
      <button type="button" className="min-h-11 text-sm underline" onClick={() => save([])}>Clear picks</button>
    </div>}
  </div>;
}

export function RemoveComparison({ slugs, slug, name }: { slugs: string[]; slug: string; name: string }) {
  const next = slugs.filter(item => item !== slug);
  return <Link prefetch={false} className={action} href={comparisonHref(next)}
    aria-label={'Remove ' + name} onClick={() => save(next)}>Remove</Link>;
}

export function ComparisonActions({ slugs }: { slugs: string[] }) {
  const [message, setMessage] = useState('');
  async function copy() {
    const href = new URL(comparisonHref(slugs), location.origin).href;
    try { await navigator.clipboard.writeText(href); setMessage('Link copied'); }
    catch { setMessage(href); }
  }
  return <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
    {slugs.length < comparisonLimit && <Link href="/shop" className={action} onClick={() => save(slugs)}>
      {slugs.length ? 'Choose another product' : 'Choose products'}
    </Link>}
    {slugs.length > 0 && <>
      <button type="button" className="min-h-11 rounded-lg bg-[#14213d] px-4 py-2 text-sm font-semibold text-white" onClick={copy}>Copy link</button>
      <Link href="/shop" className={action} onClick={() => save([])}>Clear picks</Link>
      {message.startsWith('https:') || message.startsWith('http:')
        ? <label className="w-full text-sm">Copy this link
          <input className="mt-1 block min-h-11 w-full rounded-lg border px-3" readOnly value={message} onFocus={e => e.target.select()}/>
        </label> : <output className="block text-sm">{message}</output>}
    </>}
  </div>;
}
