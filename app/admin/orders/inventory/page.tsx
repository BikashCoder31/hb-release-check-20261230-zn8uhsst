import { env } from 'cloudflare:workers';
import { AdminPageTitle } from '@/components/admin/page-help';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireDatabase } from '@/lib/db/d1';
import { requireStaffPage } from '@/lib/auth/staff';
import { inventoryWorkspace } from '@/lib/orders/warehouse-inventory';
import { WarehouseInventory } from '@/components/admin/warehouse-inventory';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Warehouse stock',
  robots: { index: false, follow: false },
};
export default async function WarehouseInventoryPage() {
  const actor = await requireStaffPage(
    '/admin/orders/inventory',
    'order.manage',
    { readOnly: true },
  );
  if (actor.role !== 'super_admin') redirect('/staff-access-denied');
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const data = await inventoryWorkspace(db, actor.id);
  return (
    <div className="mx-auto max-w-5xl space-y-5 text-[#14213D]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AdminPageTitle>
          <h1 className="font-heading text-3xl sm:text-4xl">Warehouse stock</h1>
        </AdminPageTitle>
        <Link
          className="inline-flex min-h-11 items-center font-semibold underline"
          href="/admin/orders/custody"
        >
          Bins and sealed parcels
        </Link>
      </div>
      <WarehouseInventory actorId={actor.id} data={data} key={actor.id} />
    </div>
  );
}
