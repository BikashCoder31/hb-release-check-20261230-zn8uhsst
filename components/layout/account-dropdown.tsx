'use client';

import { Menu } from '@base-ui/react/menu';
import { Check, ChevronDown, LogOut, ShieldCheck, Store, UserRound, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { accountActions, AccountSignOutForm } from '@/components/account/account-actions';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { StaffShortcut } from '@/lib/auth/staff-workspace-link';
import type { SellerWorkspaceLink } from '@/lib/sellers/workspace-link';

const item = 'flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-semibold leading-5 text-[#142D56] outline-none hover:bg-[#F0F3F8] data-highlighted:bg-[#F0F3F8] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#142D56]';
const shopping = [accountActions.dashboard, accountActions.orders, accountActions.refunds, accountActions.wallet];
const settings = [accountActions.profile, accountActions.addresses];

type Shortcut = { href: string; label: string; icon: LucideIcon };
type Props = {
  sellerLink: SellerWorkspaceLink | null;
  staffLabel: StaffShortcut | null;
  staffOnly?: boolean;
  signOutPath: string;
};

export function AccountDashboardLink({ staffSignOut }: { staffSignOut?: string } = {}) {
  if (staffSignOut) return (
    <AccountSignOutForm action={staffSignOut} inline>
      <button type="submit" className="header-action header-account" aria-label="Sign out">
        <LogOut className="size-5" aria-hidden="true" />
        <span className="hidden lg:inline">Sign out</span>
      </button>
    </AccountSignOutForm>
  );
  return (
    <Link prefetch={false} href={accountActions.dashboard.href} className="header-action header-account">
      <UserRound className="size-5" aria-hidden="true" />
      <span className="hidden lg:inline">Account</span>
      <span className="sr-only lg:hidden">My account</span>
    </Link>
  );
}

const subscribe = () => () => {};

export function AccountDropdown({ sellerLink, staffLabel, staffOnly, signOutPath }: Props) {
  const pathname = usePathname();
  // Keep a usable action before hydration and when the menu is paused.
  const interactive = useSyncExternalStore(subscribe, () => true, () => false);
  if (!interactive) return <AccountDashboardLink staffSignOut={staffOnly ? signOutPath : undefined} />;
  const work: Shortcut[] = [];
  if (sellerLink) work.push({ ...sellerLink, icon: Store });
  if (staffLabel) work.push({ href: '/admin', label: staffLabel, icon: ShieldCheck });

  function shortcut({ href, label, icon: Icon }: Shortcut) {
    const current = pathname === href;
    return (
      <Menu.LinkItem key={href} closeOnClick label={label}
        render={<Link href={href} prefetch={false} />}
        aria-current={current ? 'page' : undefined}
        className={item + ' aria-[current=page]:bg-[#F5EFE3]'}>
        <Icon className="size-[18px] shrink-0" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">{label}</span>
        {current && <Check className="ml-auto size-4 shrink-0 text-[#236548]" aria-hidden="true" />}
      </Menu.LinkItem>
    );
  }

  return (
    <DropdownMenu key={pathname} modal={false}>
      <DropdownMenuTrigger aria-label="Account" className="header-action header-account group cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#142D56]">
        <UserRound className="size-5" aria-hidden="true" />
        <span className="hidden lg:inline">Account</span>
        <ChevronDown className="hidden size-4 group-aria-expanded:rotate-180 lg:block" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} aria-label="Account shortcuts"
        className="w-[min(17.5rem,calc(100vw-1rem))] min-w-0 overscroll-contain rounded-2xl bg-white p-2 text-[#142D56] shadow-xl ring-[#142D56]/15 motion-reduce:animate-none">
        {staffOnly ? (
          <p className="px-3 py-2 text-sm leading-5 text-[#465573]">
            You’re signed in as staff. To shop, sign in with a customer account.
          </p>
        ) : <>
          {shopping.map(shortcut)}
          <Menu.Separator className="mx-2 my-1 h-px bg-[#E4E8EF]" />
          {settings.map(shortcut)}
        </>}
        {work.length > 0 && <>
          <Menu.Separator className="mx-2 my-1 h-px bg-[#E4E8EF]" />
          {work.map(shortcut)}
        </>}
        <AccountSignOutForm action={signOutPath}>
          <Menu.Item nativeButton render={<button type="submit" aria-label="Sign out" />} closeOnClick={false} className={item + ' text-[#A8232E]'}>
            <LogOut className="size-[18px] shrink-0" aria-hidden="true" />
            Sign out
          </Menu.Item>
        </AccountSignOutForm>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
