'use client';
import { useEffect, useState, type ReactNode } from 'react';
import {
  Store,
  ContactRound,
  ShieldAlert,
  History,
  MapPin,
  CalendarDays,
  ArrowUp,
} from 'lucide-react';
import {
  profileSections,
  type ProfileSection,
} from '@/lib/sellers/profile-sections';

const icons = {
  'shop-details': Store,
  contacts: ContactRound,
  corrections: ShieldAlert,
  history: History,
  workshop: MapPin,
  holiday: CalendarDays,
};
type Props = {
  panels: Partial<Record<ProfileSection, ReactNode>>;
  historyPage?: boolean;
  openRequests: number;
};

// Keep forms mounted so a seller can check other sections without losing an
// unfinished draft, selected file or pending submission. Links also work on reload.
export function ShopProfileSections({
  panels,
  historyPage = false,
  openRequests,
}: Props) {
  const [selected, select] = useState<ProfileSection | null>(null);
  const sections = profileSections.filter((section) => !!panels[section.id]);
  const hasHoliday = !!panels.holiday,
    hasWorkshop = !!panels.workshop;
  useEffect(() => {
    function read() {
      const fragment = location.hash.slice(1);
      const id =
        fragment === 'shop-preview' || fragment === 'edit-shop-profile'
          ? 'shop-details'
          : fragment === 'holiday-heading'
          ? 'holiday'
          : fragment === 'profile-contact-title'
            ? 'contacts'
            : fragment;
      const match = profileSections.find(
        (s) =>
          s.id === id &&
          (id !== 'holiday' || hasHoliday) &&
          (id !== 'workshop' || hasWorkshop),
      );
      select(match?.id ?? (historyPage ? 'history' : 'shop-details'));
      if (fragment === 'shop-preview' || fragment === 'edit-shop-profile') {
        requestAnimationFrame(() => {
          if (location.hash !== '#' + fragment) return;
          const target = document.getElementById(fragment);
          if (target?.contains(document.activeElement)) return;
          target?.scrollIntoView({ block: 'start' });
          target?.focus({ preventScroll: true });
        });
      }
    }
    read();
    window.addEventListener('hashchange', read);
    window.addEventListener('popstate', read);
    return () => {
      window.removeEventListener('hashchange', read);
      window.removeEventListener('popstate', read);
    };
  }, [hasHoliday, hasWorkshop, historyPage]);
  const active = selected ?? (historyPage ? 'history' : 'shop-details');
  return (
    <div className="min-w-0">
      <nav
        id="shop-sections"
        aria-label="Shop sections"
        className="mt-5 grid min-w-0 scroll-mt-32 grid-cols-2 gap-2 sm:gap-3 md:grid-cols-3"
      >
        {sections.map(({ id, name, hint }) => {
          const Icon = icons[id],
            current = active === id;
          return (
            <a
              key={id}
              href={'#' + id}
              aria-label={name}
              aria-controls={id}
              aria-current={current ? 'location' : undefined}
              onClick={(e) => {
                if (
                  e.button ||
                  e.metaKey ||
                  e.shiftKey ||
                  e.ctrlKey ||
                  e.altKey
                )
                  return;
                e.preventDefault();
                if (location.hash !== '#' + id)
                  history.pushState(history.state, '', '#' + id);
                select(id);
                requestAnimationFrame(() => {
                  const panel = document.getElementById(id);
                  if (location.hash !== '#' + id || panel?.contains(document.activeElement)) return;
                  if (
                    panel &&
                    panel.getBoundingClientRect().top > innerHeight - 120
                  )
                    panel.scrollIntoView({ block: 'start' });
                  panel?.focus({ preventScroll: true });
                });
              }}
              className={
                'flex min-w-0 flex-col items-start gap-2 rounded-xl border p-3 text-left outline-offset-4 transition-colors sm:flex-row sm:gap-3 sm:p-4 ' +
                (current
                  ? 'border-[#14213D] bg-[#14213D] text-white'
                  : 'border-[#e2d6c5] bg-white text-[#14213D] hover:border-[#a8232e]')
              }
            >
              <Icon
                className={
                  'mt-0.5 size-5 shrink-0 ' +
                  (current ? 'text-white' : 'text-[#a8232e]')
                }
                aria-hidden="true"
              />
              <span className="min-w-0 wrap-anywhere">
                <strong className="block text-sm leading-5 sm:text-base">
                  {name}
                </strong>
                <span
                  className={
                    'mt-1 block text-sm leading-5 ' +
                    (current ? 'text-[#e4eafa]' : 'text-[#505e75]')
                  }
                >
                  {id === 'corrections' && openRequests
                    ? openRequests === 1
                      ? '1 open request'
                      : openRequests + ' open requests'
                    : hint}
                </span>
              </span>
            </a>
          );
        })}
      </nav>
      {sections.map(({ id, name }) => (
        <section
          key={id}
          id={id}
          tabIndex={-1}
          aria-label={name + ' section'}
          className="mt-5 min-w-0 scroll-mt-32 space-y-5 focus-visible:outline-offset-4"
          hidden={selected !== null && id !== active}
        >
          {panels[id]}
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-2 font-semibold underline"
            onClick={() => {
              const nav = document.getElementById('shop-sections');
              nav?.scrollIntoView({ block: 'start' });
              nav
                ?.querySelector<HTMLElement>('[aria-current]')
                ?.focus({ preventScroll: true });
            }}
          >
            <ArrowUp className="size-4" aria-hidden="true" />
            Back to shop sections
          </button>
        </section>
      ))}
    </div>
  );
}
