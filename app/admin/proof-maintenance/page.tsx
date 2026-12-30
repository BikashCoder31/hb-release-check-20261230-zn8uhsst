import { env } from 'cloudflare:workers';
import { redirect } from 'next/navigation';
import { requireStaffPage } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { proofInventory } from '@/lib/sellers/proof-maintenance';
import type { SellerProofBindings } from '@/lib/sellers/proof-storage';
import {
  canPractise,
  type LocalServiceCheckBindings,
} from '@/lib/staging/service-checks';
import { AdminPageTitle } from '@/components/admin/page-help';
import { ProofMaintenance } from '@/components/admin/proof-maintenance';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Protect older documents · Super Admin' };

export default async function ProofMaintenancePage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const staff = await requireStaffPage(
    '/admin/proof-maintenance',
    'business_settings.manage',
  );
  if (staff.role !== 'super_admin') redirect('/staff-access-denied');
  const db = requireDatabase(env as { DB?: D1Database });
  const info = await proofInventory(
    db,
    env as SellerProofBindings,
    staff.id,
    Number((await searchParams).page),
  );
  return (
    <>
      <AdminPageTitle>
        <h1 className="section-title">Protect older documents</h1>
      </AdminPageTitle>
      <ProofMaintenance
        actor={staff.id}
        localPractice={canPractise(db, env as LocalServiceCheckBindings)}
        key={staff.id + '-' + info.page}
        info={info}
      />
    </>
  );
}
