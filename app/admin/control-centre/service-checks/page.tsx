import { env } from 'cloudflare:workers';
import { redirect } from 'next/navigation';
import { AdminPageTitle } from '@/components/admin/page-help';
import { ServiceChecks } from '@/components/admin/service-checks';
import { requireStaffPage } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import {
  ServiceAccessError,
  serviceOverview,
  type ServiceBindings,
} from '@/lib/control-centre/service-checks';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Service checks · Control Centre' };

export default async function ServiceChecksPage() {
  const staff = await requireStaffPage(
    '/admin/control-centre/service-checks',
    'business_settings.manage',
  );
  if (staff.role !== 'super_admin') redirect('/staff-access-denied');
  const bindings = env as ServiceBindings;
  const view = await serviceOverview(
    requireDatabase(bindings),
    bindings,
    staff.id,
  ).catch((error) => {
    if (error instanceof ServiceAccessError) redirect('/staff-access-denied');
    throw error;
  });
  return (
    <>
      <AdminPageTitle>
        <h1 className="section-title">Service checks</h1>
      </AdminPageTitle>
      <ServiceChecks
        key={staff.id + ':' + view.now}
        actor={staff.id}
        view={view}
      />
    </>
  );
}
