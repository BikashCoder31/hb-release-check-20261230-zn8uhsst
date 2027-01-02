import { House, MapPin, Package, Undo2, UserRound, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';

// Shared by the storefront shortcuts and the full account navigation.
export const accountActions = {
  dashboard: { href: '/account', label: 'My dashboard', icon: House },
  orders: { href: '/account/orders', label: 'My orders', icon: Package },
  refunds: { href: '/account/refunds', label: 'Returns & refunds', icon: Undo2 },
  wallet: { href: '/account/wallet', label: 'Wallet & rewards', icon: Wallet },
  profile: { href: '/account/profile', label: 'My profile', icon: UserRound },
  addresses: { href: '/account/addresses', label: 'Addresses', icon: MapPin },
} as const;

export function AccountSignOutForm({ action, children, inline = false }: { action: string; children: ReactNode; inline?: boolean }) {
  return (
    <form data-form-id="identity.logout" method="POST" action={action} target="_top" className={inline ? 'shrink-0' : 'shrink-0 border-t border-[#EFE7D9] pt-1'}>
      {children}
    </form>
  );
}
