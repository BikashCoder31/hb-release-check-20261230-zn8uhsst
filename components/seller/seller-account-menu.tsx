'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type MouseEvent as LinkClick, type ReactNode } from 'react';
import {
  BriefcaseBusiness, ChevronDown, ChevronRight, CircleHelp, Eye, FileText,
  Landmark, LayoutGrid, PenLine, ShieldCheck, ShoppingBag, X, type LucideIcon,
} from 'lucide-react';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { matchingNotificationScope, NOTIFICATION_ACCESS_EVENT } from '@/lib/operations/notification-client-events';
import type { SellerMenu } from '@/lib/sellers/account-menu';
import { SELLER_ACCESS_EVENT, sellerAccessDenied } from '@/lib/sellers/client-access';
import { sellerSupportHref } from '@/lib/sellers/workspace-navigation';

type Props = {
  actorId: string;
  sellerId: string | null;
  name: string;
  initials: string;
  photo?: ReactNode;
  securityHref: string;
  publicHref: string | null;
  signOut: ReactNode;
};
type Result = SellerMenu | 'loading' | 'failed' | 'paused' | 'changed';

function move(this: HTMLDialogElement, event: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.metaKey || event.altKey || event.ctrlKey) return;
  const items = Array.from(this.querySelectorAll<HTMLElement>('a[href], button')).filter(el => el.getClientRects().length);
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' || (index === -1 && event.key === 'ArrowUp') ? items.length - 1 :
    (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
  items[next].focus();
}

export function SellerAccountMenu({ actorId, sellerId, name, initials, photo, securityHref, publicHref, signOut }: Props) {
  // Only the Seller Studio toolbar mounts this dialog. Keep its name stable across hydration.
  const id = 'seller-account-shortcuts';
  const panel = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Result>('loading');
  const menu = typeof result === 'object' ? result : null;
  const close = () => panel.current?.close();

  useEffect(() => {
    const dialog = panel.current;
    const dismiss = () => dialog?.close();
    const outside = (event: MouseEvent) => { if (event.target === dialog) dismiss(); };
    const invalidate = (event: Event) => {
      if ((event as CustomEvent).detail?.actorId !== actorId &&
          !matchingNotificationScope(event, { workspace: 'seller', accountId: actorId })) return;
      pending.current?.abort();
      setResult('changed');
    };
    dialog?.addEventListener('click', outside);
    dialog?.addEventListener('keydown', move);
    window.addEventListener('pagehide', dismiss);
    window.addEventListener('popstate', dismiss);
    window.addEventListener(SELLER_ACCESS_EVENT, invalidate);
    window.addEventListener(NOTIFICATION_ACCESS_EVENT, invalidate);
    return () => {
      pending.current?.abort();
      dialog?.removeEventListener('click', outside);
      dialog?.removeEventListener('keydown', move);
      window.removeEventListener('pagehide', dismiss);
      window.removeEventListener('popstate', dismiss);
      window.removeEventListener(SELLER_ACCESS_EVENT, invalidate);
      window.removeEventListener(NOTIFICATION_ACCESS_EVENT, invalidate);
    };
  }, [actorId]);

  async function load() {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setResult('loading');
    try {
      const response = await fetch('/api/seller/account-menu', {
        cache: 'no-store', signal: request.signal,
        headers: { [ACTOR_INTENT_HEADER]: actorId, 'X-Hastabazaar-Shop': sellerId ?? '' },
      });
      if (request.signal.aborted) return;
      if ([401, 403, 409].includes(response.status)) {
        sellerAccessDenied(actorId);
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json() as { menu: SellerMenu | null };
      if (!request.signal.aborted) setResult(data.menu ?? 'paused');
    } catch {
      if (!request.signal.aborted) setResult('failed');
    }
  }

  function navigate(event: LinkClick<HTMLAnchorElement>) {
    close();
    const link = event.currentTarget;
    // The router can replace a fragment without firing hashchange. On the same
    // page keep the current forms mounted and let their section listeners run.
    if (event.defaultPrevented || event.button || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey ||
        !link.hash || link.origin !== location.origin || link.pathname !== location.pathname || link.search) return;
    event.preventDefault();
    if (location.hash !== link.hash) {
      location.hash = link.hash;
    } else {
      const target = document.getElementById(link.hash.slice(1));
      target?.scrollIntoView({ block: 'start' });
      target?.focus({ preventScroll: true });
    }
  }

  function row(href: string, label: string, Icon: LucideIcon, hint?: string | null) {
    return <Link href={href} prefetch={false} className="studio-account-row" onClick={navigate}
      aria-label={hint ? label + ', ' + hint : undefined}>
      <Icon aria-hidden="true" /><span>{label}</span>
      {hint && <span className="studio-account-hint">{hint}</span>}
      <ChevronRight aria-hidden="true" />
    </Link>;
  }

  const viewShop = menu?.view === 'public' && publicHref;
  const register = menu?.edit === 'apply' || menu?.edit === 'finish';
  const avatar = <span aria-hidden="true" className="studio-account-avatar">{photo ?? initials}</span>;
  return <>
    <button type="button" className="studio-account-trigger" aria-label="Seller account menu"
      aria-controls={id} aria-expanded={open} aria-haspopup="dialog" onClick={() => {
        panel.current?.showModal();
        panel.current?.focus({preventScroll:true});
        setOpen(true);
        if (result !== 'changed') void load();
      }}>
      {avatar}<ChevronDown aria-hidden="true" />
    </button>
    <dialog id={id} ref={panel} className="studio-account" aria-label="Seller account menu"
      onClose={() => {
        if (panel.current?.open) return;
        pending.current?.abort();
        setOpen(false);
        setResult(previous => previous === 'changed' ? previous : 'loading');
      }}>
      <div className="studio-account-scroll">
        <div className="studio-account-head">
          <div className="flex min-w-0 items-center gap-3">
            {avatar}
            <div className="min-w-0 flex-1">
              <h2 className="wrap-anywhere text-[19px] leading-tight font-bold tracking-tight">{name}</h2>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium text-[#576681]">
                Seller Studio
                {menu && <span className="studio-account-state" data-live={menu.status === 'Shop open'}>{menu.status}</span>}
              </p>
            </div>
            <button type="button" className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full lg:hidden"
              aria-label="Close account menu" onClick={close}><X aria-hidden="true" className="size-5" /></button>
          </div>
          {(menu?.view || menu?.edit) && <div className="studio-account-actions">
            {menu.view && <Link href={viewShop || '/seller/profile#shop-preview'} prefetch={false} onClick={navigate}>
              <Eye aria-hidden="true" />{viewShop ? 'View my shop' : 'Preview shop'}
            </Link>}
            {menu.edit && (menu.edit === 'profile' ?
              <Link href="/seller/profile#edit-shop-profile" prefetch={false} onClick={navigate}><PenLine aria-hidden="true" />Edit shop profile</Link> :
              <Link href={menu.edit === 'apply' ? '/sell/apply' : register ? '/seller/registration#seller-registration-details' : '/seller/registration'}
                prefetch={false} onClick={navigate}><FileText aria-hidden="true" />{register ? 'Finish registration' : 'View application'}</Link>)}
          </div>}
        </div>
        {!menu && <div aria-live="polite" className="space-y-1 px-3 py-3 text-sm">
          {result === 'loading' ? 'Checking your shop…' : result === 'changed' ?
            <>Your account changed. <Link prefetch={false} target="_top" href="/seller" className="font-semibold underline" onClick={close}>Reopen Seller Studio</Link></> :
            result === 'paused' ? <>The menu changed. <Link prefetch={false} target="_top" href="/seller" className="font-semibold underline" onClick={close}>Reload Seller Studio</Link></> :
              <>We couldn’t load your shortcuts. <button type="button" className="min-h-11 font-semibold underline" onClick={load}>Try again</button></>}
        </div>}
        {(menu?.bank || menu?.documents) && <section>
          <h3>Business details</h3>
          {menu.bank && row('/seller/finance#bank-details', 'Bank details', Landmark, menu.bankHint)}
          {menu.documents && row('/seller/registration', 'Documents & agreement', FileText, menu.fixes ? menu.fixes + ' to fix' : null)}
        </section>}
        {result !== 'changed' && <section>
          <h3>{menu?.help ? 'Account & help' : 'My account'}</h3>
          {row(securityHref, 'Account security', ShieldCheck)}
          {menu?.help && row(sellerSupportHref, 'Help & support', CircleHelp)}
        </section>}
        {(menu?.shopping || menu?.browse || menu?.staff) && <section>
          <h3>{menu.staff ? 'Switch workspace' : 'Shopping'}</h3>
          {menu.shopping && row('/account', 'Switch to shopping', ShoppingBag)}
          {menu.browse && row('/shop', 'Browse products', LayoutGrid)}
          {menu.staff && row('/admin', menu.staff, BriefcaseBusiness)}
        </section>}
      </div>
      {signOut}
    </dialog>
  </>;
}
