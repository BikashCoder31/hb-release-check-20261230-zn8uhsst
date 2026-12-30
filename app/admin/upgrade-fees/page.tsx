import { AdminPageTitle } from '@/components/admin/page-help';
import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireStaffPage } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import {
  conversionRuntime,
  upgradeEnvironment,
} from '@/lib/managed-commerce/upgrade-environment';
import { upgradeFeePanel } from '@/lib/managed-commerce/upgrade-fees';
import { UpgradeFees } from '@/components/admin/upgrade-fees';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Upgrade fees · Super Admin' };
export default async function UpgradeFeesPage() {
  const actor = await requireStaffPage(
    '/admin/upgrade-fees',
    'business_settings.manage',
  );
  if (actor.role !== 'super_admin') redirect('/staff-access-denied');
  const environment = upgradeEnvironment();
  const native = conversionRuntime(environment);
  return (
    <div className="min-w-0 space-y-5">
      <Link className="underline" href="/admin/control-centre?view=setup">
        Back to Control Centre
      </Link>
      <AdminPageTitle>
        <h1 className="section-title">
          {native ? 'Registered seller fees' : 'Practice upgrade fees'}
        </h1>
      </AdminPageTitle>
      {native && (
        <Link
          href="/admin/sellers#seller-conversions"
          className="section-link inline-flex min-h-11 items-center"
        >
          Review registered shop requests
        </Link>
      )}
      {native || environment.simulationAllowed ? (
        <UpgradeFees
          key={actor.id}
          actor={actor.id}
          native={native}
          initial={await upgradeFeePanel(
            requireDatabase(env as { DB?: D1Database }),
            undefined,
            native,
          )}
        />
      ) : (
        <p>
          Only a practice workspace can try these fees. Live upgrades are
          unavailable.
        </p>
      )}
    </div>
  );
}
