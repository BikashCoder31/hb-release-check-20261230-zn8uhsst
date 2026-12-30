'use client';

import Image from 'next/image';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Gift, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { PhotoPage } from '@/lib/reviews/tools';

const photo = (id: string) => '/api/review-photos/' + encodeURIComponent(id);
const button = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border bg-white px-3 text-sm font-semibold text-[#14213d]';

export function ReviewGallery({gallery, path}: {gallery: PhotoPage; path: string}) {
  const {ids, total, page, pages, offered = []} = gallery;
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const active = index < ids.length ? index : 0;
  const number = (page - 1) * 8 + active + 1;
  const href = (value: number) => path + (path.includes('?') ? '&' : '?') + 'photoPage=' + value + '#review-photos';
  return (
    <section id="review-photos" className="mt-5 min-w-0 scroll-mt-24" aria-labelledby="review-photos-heading">
      <h3 id="review-photos-heading" className="font-semibold">Buyer photos ({total})</h3>
      {offered.length>0 && <p className="mt-1 text-sm">A gift marks a review where points were offered for any rating.</p>}
      <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-8">
        {ids.map((id, i) => (
          <button type="button" key={id} aria-label={'Open buyer photo ' + ((page - 1) * 8 + i + 1) + (offered.includes(id) ? ', points offered' : '')}
            className="relative aspect-square min-h-11 overflow-hidden rounded-lg border bg-white focus-visible:outline-2 focus-visible:outline-primary"
            onClick={() => { setIndex(i); dialog.current?.showModal(); }}>
            <Image src={photo(id)} width={128} height={128} unoptimized alt="" data-media-mode="cover" className="size-full object-cover" />
            {offered.includes(id)&&<span aria-hidden="true" className="absolute right-1 bottom-1 grid size-6 place-items-center rounded-full bg-white text-base text-[#14213d]"><Gift className="size-4"/></span>}
          </button>
        ))}
      </div>
      {pages > 1 && <nav className="mt-2 flex flex-wrap items-center gap-2 text-sm" aria-label="Buyer photo pages">
        {page > 1 && <Link href={href(page - 1)} className={button}>Previous photos</Link>}
        <span>Page {page} of {pages}</span>
        {page < pages && <Link href={href(page + 1)} className={button}>More photos</Link>}
      </nav>}
      <dialog ref={dialog} className="m-auto w-[min(94vw,44rem)] rounded-2xl bg-white p-4 text-[#14213d] backdrop:bg-black/70"
        aria-label="Buyer photos" onKeyDown={event => {
          if (event.key === 'ArrowLeft') setIndex((active + ids.length - 1) % ids.length);
          if (event.key === 'ArrowRight') setIndex((active + 1) % ids.length);
        }}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm font-semibold" aria-live="polite">Buyer photo {number} of {total}</p>
          <button type="button" className={button} onClick={() => dialog.current?.close()}><X aria-hidden className="mr-1 size-4"/>Close</button>
        </div>
        {offered.includes(ids[active])&&<p className="mb-2 text-sm">Points were offered for this review. Every rating had the same offer.</p>}
        <Image src={photo(ids[active])} width={900} height={900} unoptimized data-media-mode="contain" alt={'Buyer photo ' + number}
          className="max-h-[60dvh] w-full rounded-lg bg-[#f8f4ed] object-contain" />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {ids.length > 1 && <button type="button" aria-label="Previous photo" className={button}
            onClick={() => setIndex((active + ids.length - 1) % ids.length)}><ChevronLeft className="size-5"/></button>}
          <a href={photo(ids[active])} className="inline-flex min-h-11 items-center text-sm underline" target="_blank" rel="noopener noreferrer">Open full size</a>
          {ids.length > 1 && <button type="button" aria-label="Next photo" className={button}
            onClick={() => setIndex((active + 1) % ids.length)}><ChevronRight className="size-5"/></button>}
        </div>
      </dialog>
    </section>
  );
}
