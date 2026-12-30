import {
  proofWriteStatus,
  type SellerProofBindings,
} from '@/lib/sellers/proof-storage';
import { directoryUpdate } from '@/lib/control-centre/directory';
import { isFeature } from '@/lib/control-centre/features';
import { operationalSetup } from '@/lib/control-centre/operational-setup';
import { listActiveCategories } from '@/lib/db/repositories/products';
import { env } from 'cloudflare:workers';
import { redirect } from 'next/navigation';
import { requireStaffPage } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { controlPanel } from '@/lib/control-centre/management';
import { AdminPageTitle } from '@/components/admin/page-help';
import { ControlCentre } from '@/components/admin/control-centre';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Control Centre · Super Admin' };

export default async function ControlCentrePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; task?: string; update?: string }>;
}) {
  const query = await searchParams;
  const showSetup = query.view === 'setup';
  const showUsage = query.view === 'usage';
  const showDirectory = query.view === 'settings';
  const update =
    showSetup || showUsage ? undefined : directoryUpdate(query.update);
  const task = showSetup && isFeature(query.task) ? query.task : undefined;
  const staff = await requireStaffPage(
    showSetup
      ? '/admin/control-centre?view=setup' + (task ? '&task=' + task : '')
      : showUsage
        ? '/admin/control-centre?view=usage'
        : '/admin/control-centre' +
          (showDirectory ? '?view=settings' : '') +
          (update ? (showDirectory ? '&' : '?') + 'update=' + update : ''),
    'business_settings.manage',
  );
  if (staff.role !== 'super_admin') redirect('/staff-access-denied');
  const db = requireDatabase(env as { DB?: D1Database });
  const [panel, categories, setup] = await Promise.all([
    controlPanel(db),
    listActiveCategories(db),
    operationalSetup(db, env as SellerProofBindings),
  ]);
  const bindings = env as SellerProofBindings;
  const proofStatus = proofWriteStatus(bindings);
  return (
    <>
      <AdminPageTitle>
        <h1 className="section-title">Control Centre</h1>
      </AdminPageTitle>
      <ControlCentre
        initialUpdate={update}
        showSetup={showSetup}
        showUsage={showUsage}
        showDirectory={showDirectory}
        setupTask={task}
        categories={categories}
        proofStatus={proofStatus}
        setup={setup}
        key={
          staff.id +
          (showSetup
            ? ':setup'
            : showUsage
              ? ':usage'
              : showDirectory
                ? ':settings'
                : ':features') +
          (task ?? update ?? '')
        }
        actor={staff.id}
        initial={panel}
      />
    </>
  );
}
