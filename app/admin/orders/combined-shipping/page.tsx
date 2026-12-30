import { env } from 'cloudflare:workers';
import { AdminPageTitle } from '@/components/admin/page-help';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireDatabase } from '@/lib/db/d1';
import { requireStaffPage } from '@/lib/auth/staff';
import { combinedWorkspace } from '@/lib/orders/combined-shipping';
import { CombinedShipping } from '@/components/admin/combined-shipping';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Combined shipping',
  robots: { index: false, follow: false },
};
export default async function CombinedShippingPage() {
  const actor = await requireStaffPage(
    '/admin/orders/combined-shipping',
    'order.manage',
    { readOnly: true },
  );
  if (actor.role !== 'super_admin') redirect('/staff-access-denied');
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const data = await combinedWorkspace(db, actor.id);
  return (
    <div className="mx-auto max-w-5xl space-y-5 text-[#14213D]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AdminPageTitle>
          <h1 className="font-heading text-3xl sm:text-4xl">
            Combined shipping
          </h1>
        </AdminPageTitle>
        <Link
          className="inline-flex min-h-11 items-center font-semibold underline"
          href="/admin/orders/custody"
        >
          Parcel storage
        </Link>
      </div>
      <CombinedShipping
        actorId={actor.id}
        data={data}
        key={actor.id}
        local={
          (env as { HASTABAZAAR_RUNTIME_ENV?: string })
            .HASTABAZAAR_RUNTIME_ENV === 'local_staging'
        }
      />
    </div>
  );
}
