'use client';

import Image from 'next/image';
import {
  mediaFrameClass,
  mediaObjectClass,
} from '@/lib/media/responsive-media';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { useRef, useState } from 'react';

const action =
  'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border bg-white px-3 text-sm font-semibold disabled:opacity-50';

export function ZoomPhoto({
  src,
  alt,
  caption,
}: {
  src: string;
  alt: string;
  caption?: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const view = useRef<HTMLElement>(null);
  const [scale, setScale] = useState(0);
  const [failed, setFailed] = useState(false);

  function resize(next: number) {
    const box = view.current;
    if (!box) return;
    const x = (box.scrollLeft + box.clientWidth / 2) / scale;
    const y = (box.scrollTop + box.clientHeight / 2) / scale;
    setScale(next);
    requestAnimationFrame(() =>
      box.scrollTo(
        x * next - box.clientWidth / 2,
        y * next - box.clientHeight / 2,
      ),
    );
  }
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className={action + ' absolute bottom-3 left-3'}
        onClick={() => {
          setFailed(false);
          setScale(1);
          dialog.current?.showModal();
        }}
      >
        <ZoomIn className="size-5" aria-hidden />
        Zoom
      </button>
      <dialog
        ref={dialog}
        aria-label="Photo viewer"
        onClose={() => setScale(0)}
        onKeyDown={(event) => {
          if (scale <= 1 || failed) return;
          const dx =
            event.key === 'ArrowRight'
              ? 80
              : event.key === 'ArrowLeft'
                ? -80
                : 0;
          const dy =
            event.key === 'ArrowDown' ? 80 : event.key === 'ArrowUp' ? -80 : 0;
          if (dx || dy) {
            event.preventDefault();
            view.current?.scrollBy(dx, dy);
          }
        }}
        className="m-auto w-[96vw] max-w-[96vw] overflow-hidden rounded-2xl bg-white text-[#14213D] backdrop:bg-black/70"
      >
        <div className="flex h-[92dvh] min-h-0 flex-col">
          <div className="flex flex-wrap items-center gap-2 p-2">
            <button
              type="button"
              className={action}
              aria-label="Zoom out"
              disabled={scale <= 1 || failed}
              onClick={() => resize(scale - 1)}
            >
              <ZoomOut className="size-5" aria-hidden />
            </button>
            <output>{scale * 100}%</output>
            <button
              type="button"
              className={action}
              aria-label="Zoom in"
              disabled={scale >= 4 || failed}
              onClick={() => resize(scale + 1)}
            >
              <ZoomIn className="size-5" aria-hidden />
            </button>
            <button
              type="button"
              className={action + ' ml-auto'}
              onClick={() => dialog.current?.close()}
            >
              Close
            </button>
          </div>
          {failed ? (
            <p role="alert" className="p-4">
              This photo cannot be enlarged now. Close this view to see the
              usual photo.
            </p>
          ) : (
            <section
              ref={view}
              aria-label="Photo"
              className="min-h-0 flex-1 overflow-auto overscroll-contain bg-[#f7f4ee]"
            >
              {scale > 0 && (
                <div
                  data-media-frame="contain"
                  className={mediaFrameClass(
                    'contain',
                    'min-h-[30dvh] w-full bg-transparent',
                  )}
                  style={{
                    width: scale * 100 + '%',
                    height: scale * 100 + '%',
                  }}
                >
                  <Image
                    data-media-mode="contain"
                    className={mediaObjectClass('contain')}
                    unoptimized
                    fill
                    sizes="100vw"
                    loading="eager"
                    src={src + '?zoom=1'}
                    alt={alt}
                    style={{ objectFit: 'contain' }}
                    onError={() => setFailed(true)}
                  />
                </div>
              )}
            </section>
          )}
          <p className="max-h-[25dvh] overflow-auto p-3 text-sm wrap-anywhere">
            {caption || alt}{' '}
            {scale > 1 &&
              'Scroll the photo or use the arrow keys to look around.'}
          </p>
        </div>
      </dialog>
    </>
  );
}
