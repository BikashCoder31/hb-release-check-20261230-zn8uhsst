import { env } from 'cloudflare:workers';
import { AdminPageTitle } from '@/components/admin/page-help';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireDatabase } from '@/lib/db/d1';
import { requireStaffPage } from '@/lib/auth/staff';
import { custodyWorkspace } from '@/lib/orders/parcel-custody';
import { ParcelStorage } from '@/components/admin/parcel-storage';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Parcel storage',
  robots: { index: false, follow: false },
};
export default async function ParcelCustodyPage() {
  const actor = await requireStaffPage(
    '/admin/orders/custody',
    'order.manage',
    { readOnly: true },
  );
  if (actor.role !== 'super_admin') redirect('/staff-access-denied');
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const data = await custodyWorkspace(db, actor.id);
  return (
    <div className="mx-auto max-w-5xl space-y-5 text-[#14213D]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AdminPageTitle>
          <h1 className="font-heading text-3xl sm:text-4xl">Parcel storage</h1>
        </AdminPageTitle>
        <Link
          className="inline-flex min-h-11 items-center font-semibold underline"
          href="/admin/orders/dispatch"
        >
          Book pickups
        </Link>
      </div>
      <ParcelStorage actorId={actor.id} data={data} key={actor.id} />
    </div>
  );
}
